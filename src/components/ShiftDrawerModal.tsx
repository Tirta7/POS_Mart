import React, { useEffect, useMemo, useState } from 'react';
import { X, Wallet, Lock, Unlock, Printer, AlertTriangle, CheckCircle2, QrCode } from 'lucide-react';
import { useSalesStore } from '../store/useSalesStore';
import { useAuthStore } from '../store/useAuthStore';
import { useSettingsStore } from '../store/useSettingsStore';
import { fetchExpensesFromServer, loadLocalExpenses, type OperationalExpense } from '../utils/expenses';
import {
  fetchShiftsFromServer,
  openShiftOnServer,
  closeShiftOnServer,
  computeLiveShiftFinancials,
  type ShiftConfig,
  type ShiftSession,
} from '../utils/shiftAttendance';
import { printShiftReport } from '../utils/shiftReportPrint';

const formatIDR = (n: number) => 'Rp ' + Math.round(Number(n) || 0).toLocaleString('id-ID');

function currentShiftLabel(): string {
  const h = new Date().getHours();
  if (h >= 6 && h < 14) return 'Shift A (Pagi)';
  if (h >= 14 && h < 22) return 'Shift B (Siang)';
  return 'Shift C (Malam)';
}

interface Props {
  open: boolean;
  onClose: () => void;
  /** dipanggil setiap status shift berubah agar header POS bisa menampilkan indikator */
  onShiftChanged?: (active: ShiftSession | null) => void;
  /** Jika true: modal tidak bisa ditutup sebelum kasir membuka shift (mode wajib kas awal) */
  forceOpenShift?: boolean;
}

const ShiftDrawerModal: React.FC<Props> = ({ open, onClose, onShiftChanged, forceOpenShift }) => {
  const { sales } = useSalesStore();
  const { currentUser } = useAuthStore();
  const { appName } = useSettingsStore();

  const [loading, setLoading] = useState(true);
  const [config, setConfig] = useState<ShiftConfig>({ requireOpeningCash: false, requireClosingReport: true, qrRotationSeconds: 30 });
  const [activeShift, setActiveShift] = useState<ShiftSession | null>(null);
  const [openingCashStr, setOpeningCashStr] = useState('');
  const [skipCash, setSkipCash] = useState(false);
  const [actualCashStr, setActualCashStr] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [closedResult, setClosedResult] = useState<ShiftSession | null>(null);
  const [liveExpenses, setLiveExpenses] = useState<OperationalExpense[]>(() => loadLocalExpenses());

  const refresh = async () => {
    setLoading(true);
    const [data, exps] = await Promise.all([
      fetchShiftsFromServer(),
      fetchExpensesFromServer().catch(() => loadLocalExpenses()),
    ]);
    setConfig(data.config);
    setActiveShift(data.activeShift);
    setLiveExpenses(exps);
    setLoading(false);
    onShiftChanged?.(data.activeShift);
  };

  useEffect(() => {
    if (open) {
      setError(null);
      setClosedResult(null);
      void refresh();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const live = useMemo(() => {
    if (!activeShift) return null;
    const cashExpenses = liveExpenses.filter((e) => {
      const m = String(e.paymentMethod || '').toUpperCase();
      return m === 'TUNAI' || m === 'KAS_KASIR';
    });
    return computeLiveShiftFinancials(activeShift, sales as any[], cashExpenses);
  }, [activeShift, sales, liveExpenses, open]);

  if (!open) return null;

  const handleOpenShift = async () => {
    setError(null);
    const mustInput = config.requireOpeningCash;
    const cash = Math.round(Number(openingCashStr.replace(/\D/g, '')) || 0);
    if (mustInput && cash <= 0) {
      setError('Pengaturan toko mewajibkan input uang kas fisik awal. Hitung uang di laci lalu isi nominalnya.');
      return;
    }
    setBusy(true);
    const res = await openShiftOnServer({
      employeeId: currentUser?.id || 'STAFF',
      employeeName: currentUser?.name || 'Kasir',
      shiftLabel: currentShiftLabel(),
      openingCash: cash,
      skipCashInput: !mustInput && skipCash,
      note: note.trim() || undefined,
    });
    setBusy(false);
    if (!res.ok || !res.session) {
      setError(res.error || 'Gagal membuka shift.');
      return;
    }
    setActiveShift(res.session);
    onShiftChanged?.(res.session);
    setOpeningCashStr('');
    setNote('');
  };

  const handleCloseShift = async () => {
    if (!activeShift || !live) return;
    setError(null);
    const actual = Math.round(Number(actualCashStr.replace(/\D/g, '')) || 0);
    if (config.requireClosingReport && actualCashStr.trim() === '') {
      setError('Wajib isi hasil hitung uang fisik di laci sebelum menutup buku shift.');
      return;
    }
    const variance = actual - live.expectedCash;
    if (variance !== 0 && !note.trim()) {
      setError(`Terdapat selisih kas ${formatIDR(variance)}. Isi catatan penjelasan selisih terlebih dahulu.`);
      return;
    }
    setBusy(true);
    const res = await closeShiftOnServer(activeShift.id, {
      actualCash: actual,
      closedBy: currentUser?.name || 'Kasir',
      note: note.trim() || undefined,
      cashSales: live.cashSales,
      nonCashSales: live.nonCashSales,
      totalSales: live.totalSales,
      cashExpenses: live.cashExpenses,
      transactionCount: live.transactionCount,
      voidCount: live.voidCount,
      totalDiscount: live.totalDiscount,
      methodBreakdown: live.methodBreakdown,
    });
    setBusy(false);
    if (!res.ok || !res.session) {
      setError(res.error || 'Gagal menutup buku shift.');
      return;
    }
    setClosedResult(res.session);
    setActiveShift(null);
    onShiftChanged?.(null);
    setActualCashStr('');
    setNote('');
  };

  const actualNum = Math.round(Number(actualCashStr.replace(/\D/g, '')) || 0);
  const variance = live ? actualNum - live.expectedCash : 0;

  const card: React.CSSProperties = { background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '10px 12px' };
  const label: React.CSSProperties = { fontSize: '10.5px', fontWeight: 800, color: '#64748b', textTransform: 'uppercase' };

  return (
    <div
      style={{ position: 'fixed', inset: 0, zIndex: 10060, background: 'rgba(15,23,42,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '14px' }}
      onClick={() => { if (!forceOpenShift || activeShift) onClose(); }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{ background: '#fff', borderRadius: '18px', width: '520px', maxWidth: '100%', maxHeight: '92vh', display: 'flex', flexDirection: 'column', overflow: 'hidden', boxShadow: '0 24px 60px rgba(15,23,42,0.3)' }}
      >
        <div style={{ padding: '14px 18px', background: 'linear-gradient(135deg, #0f172a 0%, #1e293b 100%)', color: '#fff', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <div style={{ fontSize: '15px', fontWeight: 900, display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Wallet size={17} color="#fde047" /> Shift &amp; Kas Laci Kasir
            </div>
            <div style={{ fontSize: '11px', color: '#94a3b8' }}>{appName} • {currentUser?.name} • {currentShiftLabel()}</div>
          </div>
          {(!forceOpenShift || activeShift) && (
            <button type="button" onClick={onClose} style={{ width: '32px', height: '32px', borderRadius: '9px', border: 'none', background: 'rgba(255,255,255,0.14)', color: '#fff', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <X size={16} />
            </button>
          )}
        </div>

        <div style={{ padding: '16px 18px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '12px' }}>
          {loading ? (
            <div style={{ padding: '28px', textAlign: 'center', color: '#64748b', fontSize: '13px' }}>Memuat data shift...</div>
          ) : closedResult?.summary ? (
            <>
              <div style={{ background: '#ecfdf5', border: '1.5px solid #86efac', borderRadius: '12px', padding: '14px', textAlign: 'center' }}>
                <CheckCircle2 size={30} color="#059669" style={{ margin: '0 auto 6px' }} />
                <div style={{ fontWeight: 900, fontSize: '15px', color: '#065f46' }}>Tutup Buku Shift Berhasil!</div>
                <div style={{ fontSize: '12px', color: '#047857' }}>{closedResult.docNo} tersimpan di Laporan &amp; Analitik → Absensi &amp; Shift</div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                <div style={card}><div style={label}>Total Penjualan</div><strong>{formatIDR(closedResult.summary.totalSales)}</strong></div>
                <div style={card}><div style={label}>Kas Seharusnya</div><strong>{formatIDR(closedResult.summary.expectedCash)}</strong></div>
                <div style={card}><div style={label}>Kas Fisik Dihitung</div><strong>{formatIDR(closedResult.summary.actualCash)}</strong></div>
                <div style={{ ...card, background: closedResult.summary.cashVariance === 0 ? '#ecfdf5' : '#fef2f2' }}>
                  <div style={label}>Selisih Kas</div>
                  <strong style={{ color: closedResult.summary.cashVariance === 0 ? '#059669' : '#dc2626' }}>
                    {closedResult.summary.cashVariance > 0 ? '+' : ''}{formatIDR(closedResult.summary.cashVariance)}
                  </strong>
                </div>
              </div>
              <button type="button" onClick={() => printShiftReport(closedResult, appName)} style={{ height: '42px', borderRadius: '11px', border: 'none', background: '#0f172a', color: '#fff', fontWeight: 800, fontSize: '13px', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}>
                <Printer size={15} /> Cetak Laporan Tutup Buku (PDF)
              </button>
              <div style={{ background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: '10px', padding: '10px 12px', fontSize: '12px', color: '#1e3a8a', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <div style={{ display: 'flex', gap: '8px' }}>
                  <QrCode size={16} style={{ flexShrink: 0, marginTop: '1px' }} />
                  <span>Langkah terakhir: tampilkan <strong>Monitor QR Absensi (/qr-absensi)</strong> lalu scan dari <strong>/absensi</strong> di HP Anda untuk <strong>Absen Pulang</strong>.</span>
                </div>
                <a
                  href="/qr-absensi"
                  style={{
                    alignSelf: 'flex-start',
                    padding: '6px 12px',
                    borderRadius: '8px',
                    background: '#2563eb',
                    color: '#ffffff',
                    fontWeight: 800,
                    fontSize: '11.5px',
                    textDecoration: 'none',
                  }}
                >
                  Buka Layar QR Absensi →
                </a>
              </div>
            </>
          ) : !activeShift ? (
            <>
              <div style={{ ...card, background: '#eff6ff', borderColor: '#bfdbfe', fontSize: '12.5px', color: '#1e3a8a', lineHeight: 1.5 }}>
                <strong>Buka Shift {currentShiftLabel()}.</strong>{' '}
                {config.requireOpeningCash
                  ? 'Pengaturan toko mewajibkan input uang kas fisik awal di laci.'
                  : 'Input uang kas fisik awal bersifat opsional (diatur Admin).'}
              </div>

              {!config.requireOpeningCash && (
                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12.5px', fontWeight: 700, color: '#334155', cursor: 'pointer' }}>
                  <input type="checkbox" checked={skipCash} onChange={(e) => setSkipCash(e.target.checked)} />
                  Lewati input kas fisik awal (mulai tanpa hitung uang laci)
                </label>
              )}

              {(config.requireOpeningCash || !skipCash) && (
                <div>
                  <div style={label}>Uang Kas Fisik Awal di Laci {config.requireOpeningCash && <span style={{ color: '#dc2626' }}>*Wajib</span>}</div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '5px', background: '#f1f5f9', borderRadius: '11px', padding: '0 12px', border: '1px solid #cbd5e1' }}>
                    <span style={{ fontWeight: 800, color: '#64748b' }}>Rp</span>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={openingCashStr ? Number(openingCashStr.replace(/\D/g, '')).toLocaleString('id-ID') : ''}
                      onChange={(e) => setOpeningCashStr(e.target.value.replace(/\D/g, ''))}
                      placeholder="0"
                      style={{ flex: 1, height: '46px', border: 'none', background: 'transparent', fontSize: '20px', fontWeight: 900, textAlign: 'right', outline: 'none' }}
                    />
                  </div>
                </div>
              )}

              <input
                type="text"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Catatan buka shift (opsional)..."
                style={{ height: '38px', borderRadius: '10px', border: '1px solid #cbd5e1', padding: '0 12px', fontSize: '12.5px' }}
              />

              <button type="button" disabled={busy} onClick={handleOpenShift} style={{ height: '48px', borderRadius: '12px', border: 'none', background: 'linear-gradient(135deg, #059669 0%, #047857 100%)', color: '#fff', fontWeight: 900, fontSize: '14.5px', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}>
                <Unlock size={17} /> {busy ? 'Membuka Shift...' : 'Buka Shift Sekarang'}
              </button>
            </>
          ) : (
            live && (
              <>
                <div style={{ ...card, background: '#ecfdf5', borderColor: '#86efac', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                  <div>
                    <div style={{ fontSize: '12px', fontWeight: 900, color: '#065f46' }}>SHIFT AKTIF • {activeShift.docNo}</div>
                    <div style={{ fontSize: '11.5px', color: '#047857' }}>
                      Dibuka {new Date(activeShift.openedAt).toLocaleString('id-ID', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })} oleh {activeShift.employeeName}
                    </div>
                  </div>
                  <span style={{ fontSize: '10px', fontWeight: 800, background: '#16a34a', color: '#fff', padding: '3px 9px', borderRadius: '999px' }}>LIVE</span>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                  <div style={card}><div style={label}>Kas Awal Laci</div><strong>{activeShift.skipCashInput ? 'Dilewati' : formatIDR(live.openingCash)}</strong></div>
                  <div style={card}><div style={label}>Total Penjualan ({live.transactionCount} nota)</div><strong>{formatIDR(live.totalSales)}</strong></div>
                  <div style={card}><div style={label}>Penjualan Tunai</div><strong style={{ color: '#059669' }}>{formatIDR(live.cashSales)}</strong></div>
                  <div style={card}><div style={label}>Non-Tunai (QRIS/Transfer/EDC)</div><strong style={{ color: '#2563eb' }}>{formatIDR(live.nonCashSales)}</strong></div>
                  <div style={card}><div style={label}>Pengeluaran Tunai</div><strong style={{ color: '#dc2626' }}>-{formatIDR(live.cashExpenses)}</strong></div>
                  <div style={{ ...card, background: '#eff6ff', borderColor: '#bfdbfe' }}><div style={label}>Kas Seharusnya di Laci</div><strong style={{ color: '#1d4ed8' }}>{formatIDR(live.expectedCash)}</strong></div>
                </div>

                <div style={{ borderTop: '1px dashed #cbd5e1', paddingTop: '12px' }}>
                  <div style={{ ...label, color: '#b91c1c', display: 'flex', alignItems: 'center', gap: '5px' }}>
                    <Lock size={12} /> Tutup Buku Shift {config.requireClosingReport && <span>*Wajib</span>}
                  </div>
                  <div style={{ fontSize: '12px', color: '#64748b', margin: '3px 0 6px' }}>Hitung uang fisik di laci, lalu isi nominal hasil hitung:</div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', background: '#fff7ed', borderRadius: '11px', padding: '0 12px', border: '1.5px solid #fdba74' }}>
                    <span style={{ fontWeight: 800, color: '#9a3412' }}>Rp</span>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={actualCashStr ? Number(actualCashStr.replace(/\D/g, '')).toLocaleString('id-ID') : ''}
                      onChange={(e) => setActualCashStr(e.target.value.replace(/\D/g, ''))}
                      placeholder="Uang fisik hasil hitung"
                      style={{ flex: 1, height: '46px', border: 'none', background: 'transparent', fontSize: '20px', fontWeight: 900, textAlign: 'right', outline: 'none' }}
                    />
                  </div>
                  {actualCashStr !== '' && (
                    <div style={{ marginTop: '6px', fontSize: '12.5px', fontWeight: 800, color: variance === 0 ? '#059669' : '#dc2626', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      {variance === 0 ? <CheckCircle2 size={14} /> : <AlertTriangle size={14} />}
                      {variance === 0 ? 'Kas cocok 100% (Balance)' : `Selisih ${variance > 0 ? 'LEBIH' : 'KURANG'} ${formatIDR(Math.abs(variance))}`}
                    </div>
                  )}
                  <input
                    type="text"
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder="Catatan tutup buku / penjelasan selisih..."
                    style={{ marginTop: '8px', width: '100%', height: '38px', borderRadius: '10px', border: '1px solid #cbd5e1', padding: '0 12px', fontSize: '12.5px', boxSizing: 'border-box' }}
                  />
                </div>

                <button type="button" disabled={busy} onClick={handleCloseShift} style={{ height: '48px', borderRadius: '12px', border: 'none', background: 'linear-gradient(135deg, #dc2626 0%, #991b1b 100%)', color: '#fff', fontWeight: 900, fontSize: '14.5px', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}>
                  <Lock size={16} /> {busy ? 'Menyimpan Laporan...' : 'Tutup Buku & Selesaikan Shift'}
                </button>
              </>
            )
          )}

          {error && (
            <div style={{ background: '#fef2f2', border: '1px solid #fecaca', color: '#991b1b', borderRadius: '10px', padding: '9px 12px', fontSize: '12.5px', fontWeight: 700, display: 'flex', gap: '8px' }}>
              <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: '1px' }} /> <span>{error}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default ShiftDrawerModal;

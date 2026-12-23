import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { QrCode, Users, Wallet, Printer, RefreshCw, ShieldCheck, Clock, ExternalLink } from 'lucide-react';
import {
  fetchAttendanceLogs,
  fetchShiftsFromServer,
  updateShiftConfigOnServer,
  type AttendanceRecord,
  type ShiftConfig,
  type ShiftSession,
} from '../utils/shiftAttendance';
import { printShiftReport } from '../utils/shiftReportPrint';
import { getSocket } from '../utils/socket';
import { useSettingsStore } from '../store/useSettingsStore';

const formatIDR = (n: number) => 'Rp ' + Math.round(Number(n) || 0).toLocaleString('id-ID');
const fmtTime = (iso?: string | null) =>
  iso ? new Date(iso).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }) : '-';

export const AttendanceShiftAdminTab: React.FC = () => {
  const { appName } = useSettingsStore();
  const [logs, setLogs] = useState<AttendanceRecord[]>([]);
  const [sessions, setSessions] = useState<ShiftSession[]>([]);
  const [config, setConfig] = useState<ShiftConfig>({ requireOpeningCash: false, requireClosingReport: true, qrRotationSeconds: 30 });
  const [section, setSection] = useState<'absensi' | 'shift'>('absensi');
  const [selectedShiftId, setSelectedShiftId] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    const [att, sh] = await Promise.all([fetchAttendanceLogs(), fetchShiftsFromServer()]);
    setLogs(att.logs);
    setConfig(sh.config);
    setSessions(sh.sessions);
  }, []);

  useEffect(() => {
    void loadData();
    const socket = getSocket();
    const onAtt = (p: any) => { if (Array.isArray(p?.logs)) setLogs(p.logs); };
    const onShift = (p: any) => {
      if (Array.isArray(p?.sessions)) setSessions(p.sessions);
      if (p?.config) setConfig((c) => ({ ...c, ...p.config }));
    };
    socket.on('attendance_updated', onAtt);
    socket.on('shifts_updated', onShift);
    return () => {
      socket.off('attendance_updated', onAtt);
      socket.off('shifts_updated', onShift);
    };
  }, [loadData]);

  const toggleConfig = async (key: 'requireOpeningCash' | 'requireClosingReport') => {
    const res = await updateShiftConfigOnServer({ [key]: !config[key] });
    if (res.ok && res.config) setConfig(res.config);
  };

  const closedSessions = useMemo(() => sessions.filter((s) => s.status === 'CLOSED'), [sessions]);
  const activeSession = useMemo(() => sessions.find((s) => s.status === 'OPEN') || null, [sessions]);
  const selectedSession = useMemo(
    () => sessions.find((s) => s.id === selectedShiftId) || closedSessions[0] || null,
    [sessions, selectedShiftId, closedSessions]
  );

  const todayStr = (() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  })();
  const todayLogs = logs.filter((l) => l.dateStr === todayStr);
  const onDuty = logs.filter((l) => !l.checkOutAt && l.dateStr === todayStr).length;

  const card: React.CSSProperties = { background: '#fff', border: '1px solid #e2e8f0', borderRadius: '14px' };
  const originUrl = typeof window !== 'undefined' ? window.location.origin : '';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '14px', flex: 1, minHeight: 0, overflowY: 'auto', paddingRight: '4px', paddingBottom: '28px' }}>
      {/* PANEL ATAS: LAYAR KIOSK QR TERPISAH + PENGATURAN FLEKSIBEL */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '14px', flexShrink: 0 }}>
        <div style={{ ...card, padding: '16px', background: 'linear-gradient(135deg, #0f172a 0%, #1e293b 100%)', color: '#fff', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: '12px' }}>
          <div>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', background: 'rgba(74,222,128,0.18)', color: '#86efac', fontSize: '10.5px', fontWeight: 800, padding: '3px 9px', borderRadius: '999px' }}>
              <QrCode size={12} /> LAYAR MONITOR QR ABSENSI TERPISAH
            </div>
            <div style={{ fontSize: '16px', fontWeight: 900, margin: '8px 0 4px' }}>Kasir Tidak Perlu Membuka Back-Office</div>
            <div style={{ fontSize: '12px', color: '#cbd5e1', lineHeight: 1.55 }}>
              QR Absensi Dinamis ({config.qrRotationSeconds || 30} detik) dipisahkan ke halaman khusus <strong>/qr-absensi</strong> serta tombol <strong>QR Absensi</strong> di Kasir POS &amp; Login, sehingga seluruh menu Back-Office tetap terkunci rapat dengan Kode OTP Administrator.
            </div>
          </div>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
            <a
              href="/qr-absensi"
              target="_blank"
              rel="noreferrer"
              style={{
                padding: '8px 13px',
                borderRadius: '10px',
                background: '#22c55e',
                color: '#052e16',
                fontWeight: 900,
                fontSize: '12px',
                textDecoration: 'none',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
              }}
            >
              <ExternalLink size={13} /> Buka Monitor QR (/qr-absensi)
            </a>
            <span style={{ fontSize: '11.5px', color: '#94a3b8' }}>
              HP Staf: <code style={{ background: 'rgba(255,255,255,0.1)', padding: '2px 6px', borderRadius: '5px', color: '#e2e8f0' }}>{originUrl}/absensi</code>
            </span>
          </div>
        </div>

        <div style={{ ...card, padding: '16px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
          <div style={{ fontSize: '13.5px', fontWeight: 900, display: 'flex', alignItems: 'center', gap: '6px' }}>
            <ShieldCheck size={16} color="#2563eb" /> Pengaturan Shift (Fleksibel)
          </div>
          {([
            { key: 'requireOpeningCash' as const, title: 'Wajib input kas fisik awal saat buka shift', desc: 'ON: kasir tidak bisa mulai jualan sebelum mengisi uang laci. OFF: kas awal opsional / bisa dilewati.' },
            { key: 'requireClosingReport' as const, title: 'Wajib laporan tutup buku saat shift selesai', desc: 'ON: kasir wajib hitung uang fisik & isi penjelasan jika ada selisih.' },
          ]).map((o) => (
            <label key={o.key} style={{ display: 'flex', gap: '10px', alignItems: 'flex-start', background: config[o.key] ? '#eff6ff' : '#f8fafc', border: `1px solid ${config[o.key] ? '#93c5fd' : '#e2e8f0'}`, borderRadius: '11px', padding: '10px 12px', cursor: 'pointer' }}>
              <input type="checkbox" checked={config[o.key]} onChange={() => void toggleConfig(o.key)} style={{ marginTop: '3px' }} />
              <div>
                <div style={{ fontSize: '12.5px', fontWeight: 800, color: '#0f172a' }}>{o.title}</div>
                <div style={{ fontSize: '11.5px', color: '#64748b', marginTop: '2px' }}>{o.desc}</div>
              </div>
            </label>
          ))}
          <div style={{ fontSize: '11.5px', color: '#64748b' }}>
            Link HP karyawan: <code style={{ background: '#f1f5f9', padding: '1px 6px', borderRadius: '5px', fontWeight: 700 }}>{typeof window !== 'undefined' ? window.location.origin : ''}/absensi</code>
          </div>
        </div>
      </div>

      {/* KPI RINGKAS */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '12px', flexShrink: 0 }}>
        <div style={{ ...card, padding: '12px 14px' }}><div style={{ fontSize: '11px', fontWeight: 800, color: '#64748b' }}>HADIR HARI INI</div><div style={{ fontSize: '21px', fontWeight: 900 }}>{todayLogs.length} orang</div></div>
        <div style={{ ...card, padding: '12px 14px' }}><div style={{ fontSize: '11px', fontWeight: 800, color: '#64748b' }}>SEDANG BERTUGAS</div><div style={{ fontSize: '21px', fontWeight: 900, color: '#059669' }}>{onDuty} orang</div></div>
        <div style={{ ...card, padding: '12px 14px' }}><div style={{ fontSize: '11px', fontWeight: 800, color: '#64748b' }}>SHIFT KASIR AKTIF</div><div style={{ fontSize: '14px', fontWeight: 900, color: activeSession ? '#047857' : '#94a3b8' }}>{activeSession ? `${activeSession.employeeName} • ${activeSession.docNo}` : 'Belum ada shift dibuka'}</div></div>
        <div style={{ ...card, padding: '12px 14px' }}><div style={{ fontSize: '11px', fontWeight: 800, color: '#64748b' }}>LAPORAN TUTUP BUKU</div><div style={{ fontSize: '21px', fontWeight: 900 }}>{closedSessions.length} shift</div></div>
      </div>

      {/* TAB INTERNAL */}
      <div style={{ display: 'flex', gap: '6px', flexShrink: 0 }}>
        {([
          { id: 'absensi' as const, label: 'Riwayat Absensi', icon: <Users size={14} /> },
          { id: 'shift' as const, label: 'Laporan Per Shift (Tutup Buku)', icon: <Wallet size={14} /> },
        ]).map((t) => (
          <button key={t.id} type="button" onClick={() => setSection(t.id)} style={{ padding: '8px 14px', borderRadius: '10px', border: section === t.id ? 'none' : '1px solid #cbd5e1', background: section === t.id ? '#0f172a' : '#fff', color: section === t.id ? '#fff' : '#334155', fontSize: '12.5px', fontWeight: 800, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
            {t.icon} {t.label}
          </button>
        ))}
        <button type="button" onClick={() => void loadData()} style={{ marginLeft: 'auto', padding: '8px 12px', borderRadius: '10px', border: '1px solid #cbd5e1', background: '#fff', fontSize: '12px', fontWeight: 700, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
          <RefreshCw size={13} /> Segarkan
        </button>
      </div>

      {section === 'absensi' ? (
        <div style={{ ...card, overflow: 'hidden', flexShrink: 0 }}>
          <div style={{ overflowX: 'auto', maxHeight: '420px', overflowY: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px', minWidth: '640px' }}>
              <thead>
                <tr style={{ background: '#f8fafc', color: '#64748b', fontSize: '10.5px', textTransform: 'uppercase', position: 'sticky', top: 0 }}>
                  <th style={{ padding: '9px 12px', textAlign: 'left' }}>Tanggal</th>
                  <th style={{ padding: '9px 10px', textAlign: 'left' }}>Karyawan</th>
                  <th style={{ padding: '9px 10px', textAlign: 'center' }}>Shift</th>
                  <th style={{ padding: '9px 10px', textAlign: 'center' }}>Masuk</th>
                  <th style={{ padding: '9px 10px', textAlign: 'center' }}>Pulang</th>
                  <th style={{ padding: '9px 10px', textAlign: 'center' }}>Durasi</th>
                  <th style={{ padding: '9px 10px', textAlign: 'center' }}>Status</th>
                </tr>
              </thead>
              <tbody>
                {logs.length === 0 && (
                  <tr><td colSpan={7} style={{ padding: '28px', textAlign: 'center', color: '#94a3b8' }}>Belum ada absensi. Minta karyawan scan QR di atas via HP mereka.</td></tr>
                )}
                {logs.slice(0, 200).map((l) => (
                  <tr key={l.id} style={{ borderTop: '1px solid #f1f5f9' }}>
                    <td style={{ padding: '8px 12px', fontWeight: 700 }}>{l.dateStr}</td>
                    <td style={{ padding: '8px 10px' }}><strong>{l.employeeName}</strong><div style={{ fontSize: '10.5px', color: '#64748b' }}>{l.employeeRole}</div></td>
                    <td style={{ padding: '8px 10px', textAlign: 'center' }}>{l.shiftCode || '-'}</td>
                    <td style={{ padding: '8px 10px', textAlign: 'center', fontWeight: 700 }}>{fmtTime(l.checkInAt)}</td>
                    <td style={{ padding: '8px 10px', textAlign: 'center', fontWeight: 700 }}>{fmtTime(l.checkOutAt)}</td>
                    <td style={{ padding: '8px 10px', textAlign: 'center' }}>{l.durationMinutes ? `${Math.floor(l.durationMinutes / 60)}j ${l.durationMinutes % 60}m` : <Clock size={12} color="#94a3b8" />}</td>
                    <td style={{ padding: '8px 10px', textAlign: 'center' }}>
                      <span style={{ fontSize: '10px', fontWeight: 800, padding: '2px 8px', borderRadius: '999px', background: l.status === 'TERLAMBAT' ? '#fef3c7' : '#dcfce7', color: l.status === 'TERLAMBAT' ? '#b45309' : '#15803d' }}>
                        {l.status === 'TERLAMBAT' ? `TELAT ${l.lateMinutes}m` : 'TEPAT WAKTU'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(260px, 0.9fr) minmax(0, 1.5fr)', gap: '14px', flexShrink: 0 }}>
          <div style={{ ...card, overflow: 'hidden', maxHeight: '460px', display: 'flex', flexDirection: 'column' }}>
            <div style={{ padding: '11px 14px', borderBottom: '1px solid #f1f5f9', fontWeight: 800, fontSize: '13px', background: '#fafbfc' }}>Arsip Shift ({sessions.length})</div>
            <div style={{ overflowY: 'auto' }}>
              {sessions.length === 0 && <div style={{ padding: '24px', textAlign: 'center', color: '#94a3b8', fontSize: '12.5px' }}>Belum ada shift tercatat.</div>}
              {sessions.map((s) => (
                <button key={s.id} type="button" onClick={() => setSelectedShiftId(s.id)} style={{ width: '100%', textAlign: 'left', padding: '11px 14px', border: 'none', borderBottom: '1px solid #f1f5f9', background: selectedSession?.id === s.id ? '#eff6ff' : '#fff', cursor: 'pointer' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '6px' }}>
                    <span style={{ fontFamily: 'monospace', fontWeight: 800, fontSize: '12px' }}>{s.docNo}</span>
                    <span style={{ fontSize: '9.5px', fontWeight: 800, padding: '2px 7px', borderRadius: '999px', background: s.status === 'OPEN' ? '#dcfce7' : '#e2e8f0', color: s.status === 'OPEN' ? '#15803d' : '#475569' }}>{s.status === 'OPEN' ? 'AKTIF' : 'DITUTUP'}</span>
                  </div>
                  <div style={{ fontSize: '12px', fontWeight: 700, marginTop: '3px' }}>{s.employeeName} • {s.shiftLabel}</div>
                  <div style={{ fontSize: '11px', color: '#64748b' }}>
                    {new Date(s.openedAt).toLocaleString('id-ID', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}
                    {s.summary ? ` • ${formatIDR(s.summary.totalSales)}` : ''}
                  </div>
                  {s.summary && s.summary.cashVariance !== 0 && (
                    <div style={{ fontSize: '11px', fontWeight: 800, color: '#dc2626', marginTop: '2px' }}>Selisih kas {formatIDR(s.summary.cashVariance)}</div>
                  )}
                </button>
              ))}
            </div>
          </div>

          <div style={{ ...card, padding: '14px 16px' }}>
            {!selectedSession ? (
              <div style={{ padding: '40px 10px', textAlign: 'center', color: '#94a3b8', fontSize: '13px' }}>Pilih shift untuk melihat laporan tutup buku.</div>
            ) : (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginBottom: '10px' }}>
                  <div>
                    <div style={{ fontWeight: 900, fontSize: '14px' }}>{selectedSession.docNo} — {selectedSession.employeeName}</div>
                    <div style={{ fontSize: '11.5px', color: '#64748b' }}>{selectedSession.shiftLabel} • Dibuka {new Date(selectedSession.openedAt).toLocaleString('id-ID')}</div>
                  </div>
                  {selectedSession.status === 'CLOSED' && (
                    <button type="button" onClick={() => printShiftReport(selectedSession, appName)} style={{ height: '34px', padding: '0 12px', borderRadius: '9px', border: '1px solid #cbd5e1', background: '#fff', fontSize: '12px', fontWeight: 800, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                      <Printer size={13} /> Cetak PDF
                    </button>
                  )}
                </div>
                {selectedSession.summary ? (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '8px' }}>
                    {[
                      ['Kas Awal', formatIDR(selectedSession.summary.openingCash)],
                      ['Penjualan Tunai', formatIDR(selectedSession.summary.cashSales)],
                      ['Non-Tunai', formatIDR(selectedSession.summary.nonCashSales)],
                      ['Pengeluaran Tunai', '-' + formatIDR(selectedSession.summary.cashExpenses)],
                      ['Kas Seharusnya', formatIDR(selectedSession.summary.expectedCash)],
                      ['Kas Fisik Dihitung', formatIDR(selectedSession.summary.actualCash)],
                      ['Total Penjualan', formatIDR(selectedSession.summary.totalSales)],
                      ['Transaksi / Void', `${selectedSession.summary.transactionCount} / ${selectedSession.summary.voidCount}`],
                    ].map(([k, v]) => (
                      <div key={k} style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '10px', padding: '8px 10px' }}>
                        <div style={{ fontSize: '10px', fontWeight: 800, color: '#64748b', textTransform: 'uppercase' }}>{k}</div>
                        <div style={{ fontSize: '14px', fontWeight: 900 }}>{v}</div>
                      </div>
                    ))}
                    <div style={{ gridColumn: '1 / -1', background: selectedSession.summary.cashVariance === 0 ? '#ecfdf5' : '#fef2f2', border: `1px solid ${selectedSession.summary.cashVariance === 0 ? '#86efac' : '#fecaca'}`, borderRadius: '10px', padding: '10px 12px', fontWeight: 900, color: selectedSession.summary.cashVariance === 0 ? '#047857' : '#b91c1c' }}>
                      {selectedSession.summary.cashVariance === 0 ? '✓ Kas Balance 100%' : `Selisih Kas: ${selectedSession.summary.cashVariance > 0 ? '+' : ''}${formatIDR(selectedSession.summary.cashVariance)}`}
                      {selectedSession.closeNote ? <div style={{ fontWeight: 600, fontSize: '12px', marginTop: '3px' }}>Catatan: {selectedSession.closeNote}</div> : null}
                    </div>
                  </div>
                ) : (
                  <div style={{ background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '10px', padding: '12px', fontSize: '12.5px', color: '#92400e', fontWeight: 700 }}>
                    Shift masih berjalan. Laporan tutup buku muncul setelah kasir menutup shift di halaman Kasir POS.
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default AttendanceShiftAdminTab;

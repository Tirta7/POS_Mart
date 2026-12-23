import React, { useEffect, useMemo, useState, lazy, Suspense } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  QrCode, CheckCircle2, Clock, LogOut, ArrowLeft, ShieldCheck, AlertCircle
} from 'lucide-react';
import { useAuthStore } from '../store/useAuthStore';
import { useSettingsStore } from '../store/useSettingsStore';
import {
  fetchAttendanceLogs,
  submitAttendanceScan,
  type AttendanceRecord,
} from '../utils/shiftAttendance';

const BarcodeScannerCamera = lazy(() => import('../components/BarcodeScannerCamera'));

const EmployeeAttendanceQrPage: React.FC = () => {
  const navigate = useNavigate();
  const { currentUser, logout } = useAuthStore();
  const { appName } = useSettingsStore();

  const [logs, setLogs] = useState<AttendanceRecord[]>([]);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [note, setNote] = useState('');
  const [statusMsg, setStatusMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const loadData = async () => {
    const data = await fetchAttendanceLogs();
    setLogs(data.logs);
  };

  useEffect(() => {
    void loadData();
  }, []);

  const todayStr = useMemo(() => {
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }, []);

  const myLogs = useMemo(
    () => logs.filter((l) => l.employeeId === currentUser?.id),
    [logs, currentUser]
  );

  const todayOpenRecord = useMemo(
    () => myLogs.find((l) => l.dateStr === todayStr && !l.checkOutAt) || null,
    [myLogs, todayStr]
  );

  const handleQrScanned = async (rawToken: string): Promise<string | null> => {
    setScannerOpen(false);
    if (!currentUser) return null;
    setIsSubmitting(true);
    setStatusMsg(null);

    const res = await submitAttendanceScan({
      qrToken: rawToken,
      employeeId: currentUser.id,
      employeeName: currentUser.name,
      employeeRole: currentUser.role,
      shiftCode: currentUser.shift || 'A',
      action: todayOpenRecord ? 'OUT' : 'IN',
      note: note.trim() || undefined,
    });

    setIsSubmitting(false);
    if (!res.ok) {
      setStatusMsg({ type: 'err', text: res.error || 'QR Absensi tidak valid atau sudah kedaluwarsa.' });
      return null;
    }

    if (res.logs) setLogs(res.logs);
    setNote('');
    setStatusMsg({
      type: 'ok',
      text:
        res.action === 'OUT'
          ? `Absen PULANG tercatat! Durasi kerja: ${res.record?.durationMinutes || 0} menit.`
          : `Absen MASUK tercatat! Status: ${res.record?.status === 'TERLAMBAT' ? `Terlambat ${res.record.lateMinutes} menit` : 'Tepat Waktu'}.`,
    });
    return 'Absensi berhasil!';
  };

  return (
    <div style={{
      position: 'fixed', inset: 0, overflowY: 'auto', WebkitOverflowScrolling: 'touch',
      background: '#f1f5f9', fontFamily: 'system-ui, -apple-system, sans-serif'
    }}>
      {/* HEADER */}
      <div style={{
        position: 'sticky', top: 0, zIndex: 40,
        background: 'linear-gradient(135deg, #0f172a 0%, #1e293b 100%)',
        color: '#fff', padding: '12px 14px', boxShadow: '0 4px 14px rgba(15,23,42,0.18)'
      }}>
        <div style={{ maxWidth: '580px', margin: '0 auto', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
            <Link to="/" style={{ width: '34px', height: '34px', borderRadius: '10px', background: 'rgba(255,255,255,0.12)', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
              <ArrowLeft size={17} />
            </Link>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: '14px', fontWeight: 900 }}>Absensi QR Karyawan</div>
              <div style={{ fontSize: '11px', color: '#94a3b8' }}>
                {appName} • <strong>{currentUser?.name}</strong> (Shift {currentUser?.shift || 'A'})
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => { logout(); navigate('/login'); }}
            style={{ border: '1px solid rgba(255,255,255,0.2)', background: 'rgba(255,255,255,0.08)', color: '#fff', borderRadius: '9px', padding: '6px 10px', fontSize: '11.5px', fontWeight: 700, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
          >
            <LogOut size={13} /> Keluar
          </button>
        </div>
      </div>

      {/* BODY */}
      <div style={{ maxWidth: '580px', margin: '0 auto', padding: '16px 14px 40px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
        {/* STATUS HARI INI */}
        <div style={{ background: '#fff', borderRadius: '16px', padding: '18px', border: '1px solid #e2e8f0', boxShadow: '0 4px 16px rgba(15,23,42,0.05)', textAlign: 'center' }}>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', background: todayOpenRecord ? '#dcfce7' : '#eff6ff', color: todayOpenRecord ? '#15803d' : '#1d4ed8', padding: '4px 12px', borderRadius: '999px', fontSize: '11.5px', fontWeight: 800 }}>
            <ShieldCheck size={14} />
            {todayOpenRecord ? 'SEDANG BERTUGAS (SUDAH ABSEN MASUK)' : 'SIAP ABSEN MASUK SHIFT'}
          </div>

          <h2 style={{ margin: '12px 0 6px', fontSize: '20px', fontWeight: 900, color: '#0f172a' }}>
            {todayOpenRecord ? 'Scan QR untuk Absen Pulang' : 'Scan QR Dinamis di Kasir'}
          </h2>
          <p style={{ margin: '0 0 16px', fontSize: '12.5px', color: '#64748b', lineHeight: 1.5 }}>
            QR Absensi di layar monitor toko (<strong>/qr-absensi</strong> atau tombol <strong>QR Absensi</strong> di Kasir POS) berganti otomatis setiap <strong>30 detik</strong> (anti-screenshot &amp; anti-titip absen).
          </p>

          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Catatan absensi (opsional, mis. tukar shift / izin telat)..."
            style={{ width: '100%', height: '38px', borderRadius: '10px', border: '1px solid #cbd5e1', padding: '0 12px', fontSize: '12.5px', marginBottom: '12px', boxSizing: 'border-box' }}
          />

          <button
            type="button"
            disabled={isSubmitting}
            onClick={() => setScannerOpen(true)}
            style={{
              width: '100%', height: '50px', borderRadius: '13px', border: 'none',
              background: todayOpenRecord
                ? 'linear-gradient(135deg, #d97706 0%, #b45309 100%)'
                : 'linear-gradient(135deg, #059669 0%, #047857 100%)',
              color: '#fff', fontWeight: 900, fontSize: '15px', cursor: 'pointer',
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '8px',
              boxShadow: '0 8px 20px rgba(15,23,42,0.18)'
            }}
          >
            <QrCode size={20} />
            <span>{isSubmitting ? 'Memverifikasi QR...' : todayOpenRecord ? 'Scan QR Absen PULANG' : 'Scan QR Absen MASUK'}</span>
          </button>

          {statusMsg && (
            <div style={{
              marginTop: '12px', padding: '10px 12px', borderRadius: '10px', fontSize: '12.5px', fontWeight: 800,
              background: statusMsg.type === 'ok' ? '#ecfdf5' : '#fef2f2',
              border: `1px solid ${statusMsg.type === 'ok' ? '#86efac' : '#fecaca'}`,
              color: statusMsg.type === 'ok' ? '#065f46' : '#991b1b',
              display: 'flex', alignItems: 'center', gap: '8px', textAlign: 'left'
            }}>
              {statusMsg.type === 'ok' ? <CheckCircle2 size={16} /> : <AlertCircle size={16} />}
              <span>{statusMsg.text}</span>
            </div>
          )}
        </div>

        {/* RIWAYAT ABSENSI SAYA */}
        <div style={{ background: '#fff', borderRadius: '16px', border: '1px solid #e2e8f0', overflow: 'hidden' }}>
          <div style={{ padding: '12px 16px', borderBottom: '1px solid #f1f5f9', fontWeight: 800, fontSize: '13px', color: '#0f172a', display: 'flex', alignItems: 'center', gap: '6px' }}>
            <Clock size={15} color="#2563eb" /> Riwayat Absensi Anda ({myLogs.length})
          </div>
          {myLogs.length === 0 ? (
            <div style={{ padding: '24px', textAlign: 'center', color: '#94a3b8', fontSize: '12.5px' }}>
              Belum ada riwayat absensi tercatat.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column' }}>
              {myLogs.slice(0, 15).map((l) => (
                <div key={l.id} style={{ padding: '11px 16px', borderBottom: '1px solid #f1f5f9', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', fontSize: '12px' }}>
                  <div>
                    <div style={{ fontWeight: 800, color: '#0f172a' }}>
                      {l.dateStr} • Shift {l.shiftCode || 'A'}
                    </div>
                    <div style={{ color: '#64748b', marginTop: '2px' }}>
                      Masuk: <strong>{new Date(l.checkInAt).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}</strong>
                      {' • '}
                      Pulang: <strong>{l.checkOutAt ? new Date(l.checkOutAt).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }) : 'Belum'}</strong>
                    </div>
                  </div>
                  <span style={{
                    fontSize: '10px', fontWeight: 800, padding: '3px 8px', borderRadius: '999px',
                    background: l.status === 'TERLAMBAT' ? '#fef3c7' : '#dcfce7',
                    color: l.status === 'TERLAMBAT' ? '#b45309' : '#15803d',
                    flexShrink: 0
                  }}>
                    {l.status === 'TERLAMBAT' ? `TELAT ${l.lateMinutes}m` : 'TEPAT WAKTU'}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {scannerOpen && (
        <Suspense fallback={null}>
          <BarcodeScannerCamera
            onScan={(code) => {
              void handleQrScanned(code);
              return null;
            }}
            onClose={() => setScannerOpen(false)}
          />
        </Suspense>
      )}
    </div>
  );
};

export default EmployeeAttendanceQrPage;

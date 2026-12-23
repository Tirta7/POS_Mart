import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import QRCode from 'qrcode';
import { QrCode, ArrowLeft, Smartphone, CheckCircle2, Clock, ShieldCheck, Copy, Check } from 'lucide-react';
import {
  fetchRotatingQrToken,
  fetchAttendanceLogs,
  type AttendanceRecord,
  type RotatingQrPayload,
} from '../utils/shiftAttendance';
import { useSettingsStore } from '../store/useSettingsStore';
import { useAuthStore } from '../store/useAuthStore';
import { getSocket } from '../utils/socket';

const fmtTime = (iso?: string | null) =>
  iso ? new Date(iso).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }) : '-';

const localTodayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export const AttendanceQrMonitorPage: React.FC = () => {
  const navigate = useNavigate();
  const { appName, appLogo } = useSettingsStore();
  const { currentUser } = useAuthStore();

  const [qr, setQr] = useState<RotatingQrPayload | null>(null);
  const [qrImg, setQrImg] = useState<string>('');
  const [remaining, setRemaining] = useState<number>(30);
  const [todayLogs, setTodayLogs] = useState<AttendanceRecord[]>([]);
  const [nowClock, setNowClock] = useState<string>(() =>
    new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  );
  const [copiedLink, setCopiedLink] = useState(false);
  const [latestFlash, setLatestFlash] = useState<AttendanceRecord | null>(null);
  const expiresRef = useRef<number>(0);

  const loadQr = useCallback(async () => {
    const payload = await fetchRotatingQrToken();
    if (!payload) return;
    setQr(payload);
    expiresRef.current = payload.expiresAt;
    try {
      const url = await QRCode.toDataURL(payload.token, {
        width: 560,
        margin: 1,
        errorCorrectionLevel: 'M',
      });
      setQrImg(url);
    } catch {
      setQrImg('');
    }
  }, []);

  const loadTodayLogs = useCallback(async () => {
    const att = await fetchAttendanceLogs();
    const todayStr = localTodayStr();
    setTodayLogs((att.logs || []).filter((l) => l.dateStr === todayStr));
  }, []);

  useEffect(() => {
    void loadQr();
    void loadTodayLogs();
    const socket = getSocket();
    const onAtt = (payload: any) => {
      const todayStr = localTodayStr();
      if (Array.isArray(payload?.logs)) {
        setTodayLogs(payload.logs.filter((l: AttendanceRecord) => l.dateStr === todayStr));
      }
      if (payload?.latest) {
        setLatestFlash(payload.latest);
        window.setTimeout(() => setLatestFlash(null), 5000);
      }
    };
    socket.on('attendance_updated', onAtt);
    return () => {
      socket.off('attendance_updated', onAtt);
    };
  }, [loadQr, loadTodayLogs]);

  useEffect(() => {
    const t = window.setInterval(() => {
      setNowClock(
        new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
      );
      const left = Math.max(0, Math.ceil((expiresRef.current - Date.now()) / 1000));
      setRemaining(left);
      if (left <= 0) {
        void loadQr();
      }
    }, 500);
    return () => window.clearInterval(t);
  }, [loadQr]);

  const scanUrl = `${typeof window !== 'undefined' ? window.location.origin : ''}/absensi`;
  const pct = qr ? Math.min(100, Math.max(0, (remaining / qr.rotationSeconds) * 100)) : 0;

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        overflowY: 'auto',
        WebkitOverflowScrolling: 'touch',
        background: 'linear-gradient(145deg, #090d16 0%, #0f172a 55%, #1e293b 100%)',
        color: '#f8fafc',
        fontFamily: "-apple-system, BlinkMacSystemFont, 'Inter', sans-serif",
        padding: '20px 16px 40px',
      }}
    >
      <div style={{ maxWidth: '960px', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: '18px' }}>
        {/* Header Bar — Bebas Back-Office */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <div
              style={{
                width: '42px',
                height: '42px',
                borderRadius: '12px',
                background: appLogo ? '#fff' : '#da291c',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontWeight: 900,
                fontSize: '18px',
                overflow: 'hidden',
              }}
            >
              {appLogo ? (
                <img src={appLogo} alt="Logo" style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
              ) : (
                (appName || 'P').charAt(0)
              )}
            </div>
            <div>
              <div style={{ fontWeight: 900, fontSize: '17px', letterSpacing: '-0.3px' }}>{appName}</div>
              <div style={{ fontSize: '12px', color: '#94a3b8', display: 'flex', alignItems: 'center', gap: '5px' }}>
                <ShieldCheck size={13} color="#4ade80" /> Monitor Kiosk Absensi Karyawan (Terpisah dari Back-Office)
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <div
              style={{
                background: 'rgba(255,255,255,0.08)',
                border: '1px solid rgba(255,255,255,0.14)',
                borderRadius: '10px',
                padding: '7px 13px',
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                fontWeight: 800,
                fontSize: '14px',
              }}
            >
              {nowClock} WIB
            </div>
            <button
              type="button"
              onClick={() => navigate(currentUser ? '/' : '/login')}
              style={{
                height: '38px',
                padding: '0 14px',
                borderRadius: '10px',
                border: '1px solid rgba(255,255,255,0.2)',
                background: 'rgba(255,255,255,0.1)',
                color: '#fff',
                fontWeight: 800,
                fontSize: '12.5px',
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
              }}
            >
              <ArrowLeft size={15} /> {currentUser ? 'Kembali ke Kasir POS' : 'Halaman Login'}
            </button>
          </div>
        </div>

        {/* Notifikasi Sukses Scan Real-Time */}
        {latestFlash && (
          <div
            style={{
              background: 'rgba(22, 163, 74, 0.22)',
              border: '1.5px solid #4ade80',
              borderRadius: '16px',
              padding: '14px 18px',
              display: 'flex',
              alignItems: 'center',
              gap: '12px',
            }}
          >
            <CheckCircle2 size={26} color="#4ade80" />
            <div>
              <div style={{ fontWeight: 900, fontSize: '15px', color: '#bbf7d0' }}>
                {latestFlash.checkOutAt ? 'Absen Pulang Tercatat!' : 'Absen Masuk Tercatat!'} — {latestFlash.employeeName}
              </div>
              <div style={{ fontSize: '12.5px', color: '#dcfce7' }}>
                Shift {latestFlash.shiftCode} • Pukul {fmtTime(latestFlash.checkOutAt || latestFlash.checkInAt)} WIB
              </div>
            </div>
          </div>
        )}

        {/* Main Grid: QR Rotating Card + Status Kehadiran Hari Ini (Tanpa Data Keuangan) */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(310px, 1fr))', gap: '18px', alignItems: 'stretch' }}>
          {/* Kiri: QR Dinamis */}
          <div
            style={{
              background: 'rgba(255,255,255,0.06)',
              border: '1px solid rgba(255,255,255,0.12)',
              borderRadius: '24px',
              padding: '24px 20px',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              textAlign: 'center',
              gap: '14px',
            }}
          >
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                background: 'rgba(74, 222, 128, 0.16)',
                color: '#86efac',
                border: '1px solid rgba(74, 222, 128, 0.35)',
                padding: '4px 12px',
                borderRadius: '999px',
                fontSize: '11.5px',
                fontWeight: 800,
              }}
            >
              <QrCode size={13} /> QR ABSENSI ANTI-SCREENSHOT • ROTASI {qr?.rotationSeconds || 30} DETIK
            </div>

            <div
              style={{
                background: '#ffffff',
                padding: '16px',
                borderRadius: '22px',
                boxShadow: '0 20px 50px rgba(0,0,0,0.45)',
              }}
            >
              {qrImg ? (
                <img
                  src={qrImg}
                  alt="QR Absensi Dinamis"
                  style={{ width: 'min(72vw, 310px)', height: 'min(72vw, 310px)', display: 'block' }}
                />
              ) : (
                <div
                  style={{
                    width: '280px',
                    height: '280px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: '#64748b',
                    fontWeight: 700,
                  }}
                >
                  Memuat QR...
                </div>
              )}
            </div>

            <div style={{ width: '100%', maxWidth: '330px' }}>
              <div style={{ height: '8px', background: 'rgba(255,255,255,0.14)', borderRadius: '999px', overflow: 'hidden' }}>
                <div
                  style={{
                    width: `${pct}%`,
                    height: '100%',
                    background: remaining <= 8 ? '#f87171' : '#4ade80',
                    transition: 'width 0.45s linear',
                  }}
                />
              </div>
              <div style={{ fontSize: '13px', color: '#cbd5e1', marginTop: '7px' }}>
                Kode QR berganti otomatis dalam{' '}
                <strong style={{ color: remaining <= 8 ? '#fca5a5' : '#4ade80', fontSize: '15px' }}>{remaining} detik</strong>
              </div>
            </div>

            <div
              style={{
                width: '100%',
                background: 'rgba(15, 23, 42, 0.7)',
                border: '1px solid rgba(255,255,255,0.1)',
                borderRadius: '14px',
                padding: '12px 14px',
                fontSize: '12.5px',
                color: '#cbd5e1',
                lineHeight: 1.5,
              }}
            >
              <div style={{ fontWeight: 800, color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px', marginBottom: '4px' }}>
                <Smartphone size={14} color="#60a5fa" /> Cara Absen dari HP Karyawan:
              </div>
              <div>
                Buka <code style={{ background: 'rgba(255,255,255,0.12)', padding: '2px 6px', borderRadius: '5px', color: '#93c5fd', fontWeight: 800 }}>{scanUrl}</code> di browser HP Anda, pilih akun, lalu arahkan kamera ke QR ini.
              </div>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard?.writeText(scanUrl);
                  setCopiedLink(true);
                  window.setTimeout(() => setCopiedLink(false), 2000);
                }}
                style={{
                  marginTop: '8px',
                  padding: '5px 12px',
                  borderRadius: '8px',
                  border: '1px solid rgba(255,255,255,0.18)',
                  background: 'rgba(255,255,255,0.08)',
                  color: '#e2e8f0',
                  fontSize: '11.5px',
                  fontWeight: 700,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '5px',
                }}
              >
                {copiedLink ? <Check size={12} color="#4ade80" /> : <Copy size={12} />}
                {copiedLink ? 'Link Tersalin' : 'Salin Link HP Karyawan'}
              </button>
            </div>
          </div>

          {/* Kanan: Daftar Kehadiran Hari Ini (Hanya Nama & Jam Hadir, Tanpa Angka Keuangan) */}
          <div
            style={{
              background: 'rgba(255,255,255,0.05)',
              border: '1px solid rgba(255,255,255,0.1)',
              borderRadius: '24px',
              padding: '20px',
              display: 'flex',
              flexDirection: 'column',
              gap: '12px',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <div style={{ fontSize: '15px', fontWeight: 900 }}>Kehadiran Karyawan Hari Ini</div>
                <div style={{ fontSize: '12px', color: '#94a3b8' }}>Tersinkron otomatis ke Laporan &amp; Analitik Administrator</div>
              </div>
              <span
                style={{
                  background: 'rgba(59, 130, 246, 0.2)',
                  color: '#93c5fd',
                  padding: '4px 10px',
                  borderRadius: '999px',
                  fontSize: '12px',
                  fontWeight: 800,
                }}
              >
                {todayLogs.length} Hadir
              </span>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: '420px', overflowY: 'auto' }}>
              {todayLogs.length === 0 ? (
                <div
                  style={{
                    padding: '46px 16px',
                    textAlign: 'center',
                    color: '#64748b',
                    fontSize: '13px',
                    border: '1px dashed rgba(255,255,255,0.12)',
                    borderRadius: '14px',
                  }}
                >
                  Belum ada karyawan yang scan absensi hari ini.
                </div>
              ) : (
                todayLogs.map((l) => (
                  <div
                    key={l.id}
                    style={{
                      background: 'rgba(15, 23, 42, 0.65)',
                      border: '1px solid rgba(255,255,255,0.08)',
                      borderRadius: '12px',
                      padding: '10px 13px',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '10px',
                    }}
                  >
                    <div>
                      <div style={{ fontWeight: 800, fontSize: '13.5px', color: '#f8fafc' }}>{l.employeeName}</div>
                      <div style={{ fontSize: '11.5px', color: '#94a3b8', display: 'flex', alignItems: 'center', gap: '6px', marginTop: '2px' }}>
                        <Clock size={11} /> Masuk {fmtTime(l.checkInAt)}
                        {l.checkOutAt ? ` • Pulang ${fmtTime(l.checkOutAt)}` : ' • Sedang Bertugas'}
                      </div>
                    </div>
                    <span
                      style={{
                        fontSize: '10.5px',
                        fontWeight: 800,
                        padding: '3px 9px',
                        borderRadius: '999px',
                        background: l.checkOutAt ? 'rgba(148,163,184,0.2)' : 'rgba(34,197,94,0.2)',
                        color: l.checkOutAt ? '#cbd5e1' : '#86efac',
                      }}
                    >
                      {l.checkOutAt ? 'SELESAI' : 'AKTIF'}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default AttendanceQrMonitorPage;

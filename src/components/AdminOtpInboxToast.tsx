import React, { useCallback, useEffect, useState } from 'react';
import { ShieldCheck, Copy, Check, X, CheckCircle2, XCircle, KeyRound } from 'lucide-react';
import { useAuthStore } from '../store/useAuthStore';
import {
  fetchAdminOtpInbox,
  sendAdminRemoteOtpDecision,
  getClientDeviceId,
  type ActiveOtpChallenge,
} from '../utils/adminOtp';
import { getSocket } from '../utils/socket';

function playOtpAlertChime() {
  try {
    const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
    const notes = [784, 1046.5, 1318.5];
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, ctx.currentTime + i * 0.11);
      gain.gain.setValueAtTime(0.35, ctx.currentTime + i * 0.11);
      gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + i * 0.11 + 0.22);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(ctx.currentTime + i * 0.11);
      osc.stop(ctx.currentTime + i * 0.11 + 0.24);
    });
  } catch {
    // Audio context blocked before interaction
  }
}

/**
 * Penerima Notifikasi Kode OTP Real-Time khusus di Perangkat / Handphone Administrator.
 * - HANYA aktif bila perangkat login menggunakan akun ber-role `Admin`.
 * - Demi keamanan: TIDAK pernah memunculkan angka OTP secara otomatis di tab browser yang SAMA
 *   yang baru saja meminta OTP (mencegah kasir mengintip jika PC kasir tertinggal dalam keadaan login Admin).
 * - Di HP / laptop Administrator lainnya, kode OTP 6 digit langsung muncul lengkap dengan tombol
 *   1-Klik "Setujui Akses" & "Tolak".
 */
export const AdminOtpInboxToast: React.FC = () => {
  const { currentUser } = useAuthStore();
  const [challenges, setChallenges] = useState<ActiveOtpChallenge[]>([]);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const isAdminAccount = currentUser?.role === 'Admin' && Boolean(currentUser?.password);

  const syncInbox = useCallback(
    async (playSound = false) => {
      if (!isAdminAccount || !currentUser) return;
      const myDevice = getClientDeviceId();
      const res = await fetchAdminOtpInbox({
        adminUsername: currentUser.username,
        adminPassword: currentUser.password,
      });
      if (!res.ok || !Array.isArray(res.activeChallenges)) return;

      // Tampilkan otomatis di HP/perangkat Admin yang berbeda dari perangkat peminta!
      const remoteOnly = res.activeChallenges.filter((c) => c.requesterDeviceId !== myDevice);
      setChallenges(remoteOnly);
      if (playSound && remoteOnly.length > 0) {
        playOtpAlertChime();
      }
    },
    [isAdminAccount, currentUser]
  );

  useEffect(() => {
    if (!isAdminAccount) {
      setChallenges([]);
      return;
    }
    void syncInbox(false);

    const socket = getSocket();
    const onPing = (payload: any) => {
      if (payload?.requesterDeviceId === getClientDeviceId()) return;
      void syncInbox(true);
    };
    const onResolved = (payload: any) => {
      if (!payload?.challengeId) return;
      setChallenges((prev) => prev.filter((c) => c.challengeId !== payload.challengeId));
    };

    socket.on('admin_otp_ping', onPing);
    socket.on('otp_challenge_resolved', onResolved);
    return () => {
      socket.off('admin_otp_ping', onPing);
      socket.off('otp_challenge_resolved', onResolved);
    };
  }, [isAdminAccount, syncInbox]);

  if (!isAdminAccount || challenges.length === 0) return null;

  const handleDecision = async (challengeId: string, decision: 'APPROVE' | 'REJECT') => {
    if (!currentUser || busyId) return;
    setBusyId(challengeId);
    const res = await sendAdminRemoteOtpDecision({
      challengeId,
      decision,
      adminUsername: currentUser.username,
      adminPassword: currentUser.password,
    });
    setBusyId(null);
    if (res.ok) {
      setChallenges((prev) => prev.filter((c) => c.challengeId !== challengeId));
    }
  };

  return (
    <div
      style={{
        position: 'fixed',
        top: 'env(safe-area-inset-top, 16px)',
        left: '50%',
        transform: 'translateX(-50%)',
        zIndex: 100990,
        width: 'min(94vw, 410px)',
        display: 'flex',
        flexDirection: 'column',
        gap: '10px',
      }}
    >
      {challenges.slice(0, 3).map((ch) => (
        <div
          key={ch.challengeId}
          style={{
            background: '#0f172a',
            color: '#ffffff',
            borderRadius: '18px',
            padding: '15px 16px',
            border: '1.5px solid #f59e0b',
            boxShadow: '0 20px 45px rgba(0,0,0,0.45)',
            fontFamily: "-apple-system, BlinkMacSystemFont, 'Inter', sans-serif",
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', background: 'rgba(245,158,11,0.2)', color: '#fcd34d', padding: '3px 9px', borderRadius: '999px', fontSize: '10.5px', fontWeight: 900 }}>
              <KeyRound size={12} /> PERMINTAAN KODE OTP BARU
            </div>
            <button
              type="button"
              onClick={() => setChallenges((prev) => prev.filter((x) => x.challengeId !== ch.challengeId))}
              style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer', padding: '2px' }}
            >
              <X size={15} />
            </button>
          </div>

          <div style={{ fontSize: '12.5px', color: '#cbd5e1', marginTop: '8px' }}>
            <strong>{ch.requesterName}</strong> ({ch.requesterRole}) meminta otorisasi untuk:
          </div>
          <div style={{ fontSize: '13.5px', fontWeight: 900, color: '#ffffff', marginTop: '2px' }}>
            {ch.actionLabel}
          </div>

          {/* Kotak 6 Angka Kode OTP */}
          <div
            style={{
              marginTop: '10px',
              background: 'rgba(255,255,255,0.08)',
              border: '1px solid rgba(255,255,255,0.16)',
              borderRadius: '12px',
              padding: '10px 12px',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
            }}
          >
            <div>
              <div style={{ fontSize: '10px', color: '#94a3b8', fontWeight: 700 }}>KODE OTP ADMINISTRATOR</div>
              <div
                style={{
                  fontSize: '24px',
                  fontWeight: 900,
                  letterSpacing: '5px',
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                  color: '#4ade80',
                }}
              >
                {ch.code}
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                navigator.clipboard?.writeText(ch.code);
                setCopiedId(ch.challengeId);
                window.setTimeout(() => setCopiedId(null), 2000);
              }}
              style={{
                padding: '7px 11px',
                borderRadius: '9px',
                border: '1px solid rgba(255,255,255,0.2)',
                background: 'rgba(255,255,255,0.1)',
                color: '#fff',
                fontSize: '11.5px',
                fontWeight: 800,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
              }}
            >
              {copiedId === ch.challengeId ? <Check size={13} color="#4ade80" /> : <Copy size={13} />}
              {copiedId === ch.challengeId ? 'Tersalin' : 'Salin'}
            </button>
          </div>

          {/* 1-Klik Setujui / Tolak Langsung dari HP Admin */}
          <div style={{ display: 'flex', gap: '8px', marginTop: '10px' }}>
            <button
              type="button"
              disabled={busyId === ch.challengeId}
              onClick={() => void handleDecision(ch.challengeId, 'REJECT')}
              style={{
                flex: 1,
                height: '36px',
                borderRadius: '10px',
                border: '1px solid rgba(248,113,113,0.4)',
                background: 'rgba(239,68,68,0.18)',
                color: '#fca5a5',
                fontWeight: 800,
                fontSize: '12px',
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '5px',
              }}
            >
              <XCircle size={14} /> Tolak
            </button>
            <button
              type="button"
              disabled={busyId === ch.challengeId}
              onClick={() => void handleDecision(ch.challengeId, 'APPROVE')}
              style={{
                flex: 1.4,
                height: '36px',
                borderRadius: '10px',
                border: 'none',
                background: '#16a34a',
                color: '#ffffff',
                fontWeight: 900,
                fontSize: '12px',
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '5px',
              }}
            >
              <CheckCircle2 size={14} /> Setujui Langsung
            </button>
          </div>
          <div style={{ fontSize: '10.5px', color: '#94a3b8', marginTop: '6px', display: 'flex', alignItems: 'center', gap: '4px' }}>
            <ShieldCheck size={11} color="#4ade80" /> Klik <strong>Setujui Langsung</strong> untuk membuka kunci layar toko secara otomatis.
          </div>
        </div>
      ))}
    </div>
  );
};

export default AdminOtpInboxToast;

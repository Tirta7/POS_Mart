import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  KeyRound,
  ShieldAlert,
  Smartphone,
  RefreshCw,
  CheckCircle2,
  X,
  Lock,
  ArrowLeft,
  Eye,
  EyeOff,
} from 'lucide-react';
import {
  requestOtpChallengeOnServer,
  verifyOtpCodeOnServer,
  fetchAdminOtpInbox,
  saveOtpGrant,
  subscribeOtpPrompt,
  resolveActiveOtpPrompt,
  type OtpScope,
  type OtpPromptRequest,
} from '../utils/adminOtp';
import { getSocket } from '../utils/socket';
import { useAuthStore } from '../store/useAuthStore';

interface CoreOtpCardProps {
  scope: OtpScope;
  actionLabel: string;
  onVerified: () => void;
  onCancel: () => void;
  cancelLabel?: string;
}

export const AdminOtpChallengeCard: React.FC<CoreOtpCardProps> = ({
  scope,
  actionLabel,
  onVerified,
  onCancel,
  cancelLabel = 'Batal',
}) => {
  const { currentUser } = useAuthStore();
  const [digits, setDigits] = useState<string[]>(['', '', '', '', '', '']);
  const [challengeId, setChallengeId] = useState<string>('');
  const [expiresAt, setExpiresAt] = useState<number>(0);
  const [remainingSec, setRemainingSec] = useState<number>(0);
  const [resendCooldown, setResendCooldown] = useState<number>(0);
  const [pushMeta, setPushMeta] = useState<{ sent: number; total: number }>({ sent: 0, total: 0 });
  const [isSending, setIsSending] = useState<boolean>(false);
  const [isVerifying, setIsVerifying] = useState<boolean>(false);
  const [error, setError] = useState<string>('');
  const [remoteApprovedBy, setRemoteApprovedBy] = useState<string>('');

  // Panel darurat buka Kotak Masuk Akun Administrator (wajib Password Akun Admin)
  const [showAdminLoginInbox, setShowAdminLoginInbox] = useState<boolean>(false);
  const [adminUser, setAdminUser] = useState<string>('admin');
  const [adminPass, setAdminPass] = useState<string>('');
  const [showPass, setShowPass] = useState<boolean>(false);
  const [inboxCode, setInboxCode] = useState<string>('');
  const [inboxLoading, setInboxLoading] = useState<boolean>(false);

  const inputRefs = useRef<Array<HTMLInputElement | null>>([]);
  const sentOnceRef = useRef<boolean>(false);

  const requestNewOtp = useCallback(async () => {
    setIsSending(true);
    setError('');
    setInboxCode('');
    setDigits(['', '', '', '', '', '']);
    const res = await requestOtpChallengeOnServer({ scope, actionLabel });
    setIsSending(false);

    if (!res.ok || !res.challengeId) {
      setError(res.error || 'Gagal mengirim Kode OTP ke Akun Administrator.');
      return;
    }
    setChallengeId(res.challengeId);
    setExpiresAt(res.expiresAt || Date.now() + 300_000);
    setResendCooldown(25);
    setPushMeta({ sent: res.pushSent || 0, total: res.pushTotal || 0 });
    window.setTimeout(() => inputRefs.current[0]?.focus(), 80);
  }, [scope, actionLabel]);

  useEffect(() => {
    if (sentOnceRef.current) return;
    sentOnceRef.current = true;
    void requestNewOtp();
  }, [requestNewOtp]);

  // Countdown masa berlaku 5 menit + cooldown kirim ulang
  useEffect(() => {
    const t = window.setInterval(() => {
      if (expiresAt > 0) {
        setRemainingSec(Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000)));
      }
      setResendCooldown((c) => (c > 0 ? c - 1 : 0));
    }, 1000);
    return () => window.clearInterval(t);
  }, [expiresAt]);

  // Dengarkan persetujuan langsung (1-Klik Remote Approval) dari HP Administrator via Socket.IO
  useEffect(() => {
    if (!challengeId) return;
    const socket = getSocket();
    const onResolved = (payload: any) => {
      if (!payload || payload.challengeId !== challengeId) return;
      if (payload.status === 'APPROVED' && payload.grantToken) {
        saveOtpGrant(
          payload.scope || scope,
          payload.grantToken,
          Number(payload.grantExpiresAt) || Date.now() + 60_000,
          Boolean(payload.singleUse)
        );
        setRemoteApprovedBy(payload.approvedBy || 'Administrator');
        window.setTimeout(() => onVerified(), 450);
      } else if (payload.status === 'REJECTED') {
        setError(`Permintaan akses ditolak oleh ${payload.approvedBy || 'Administrator'}.`);
      }
    };
    socket.on('otp_challenge_resolved', onResolved);
    return () => {
      socket.off('otp_challenge_resolved', onResolved);
    };
  }, [challengeId, scope, onVerified]);

  const submitVerify = useCallback(
    async (rawCode: string) => {
      const clean = rawCode.replace(/\D/g, '').slice(0, 6);
      if (clean.length !== 6 || !challengeId || isVerifying) return;
      setIsVerifying(true);
      setError('');
      const res = await verifyOtpCodeOnServer({ challengeId, code: clean });
      setIsVerifying(false);
      if (!res.ok || !res.grantToken) {
        setError(res.error || 'Kode OTP salah.');
        return;
      }
      saveOtpGrant(
        res.scope || scope,
        res.grantToken,
        Number(res.grantExpiresAt) || Date.now() + 60_000,
        Boolean(res.singleUse)
      );
      onVerified();
    },
    [challengeId, isVerifying, scope, onVerified]
  );

  const handleDigitChange = (idx: number, val: string) => {
    const clean = val.replace(/\D/g, '');
    if (!clean) {
      const next = [...digits];
      next[idx] = '';
      setDigits(next);
      return;
    }
    // Jika paste 6 digit sekaligus
    if (clean.length >= 6) {
      const arr = clean.slice(0, 6).split('');
      setDigits(arr);
      void submitVerify(arr.join(''));
      return;
    }
    const ch = clean.slice(-1);
    const next = [...digits];
    next[idx] = ch;
    setDigits(next);
    if (idx < 5) {
      inputRefs.current[idx + 1]?.focus();
    }
    const joined = next.join('');
    if (joined.length === 6 && !next.includes('')) {
      void submitVerify(joined);
    }
  };

  const handleKeyDown = (idx: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace' && !digits[idx] && idx > 0) {
      inputRefs.current[idx - 1]?.focus();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      void submitVerify(digits.join(''));
    }
  };

  const handleCheckAdminInbox = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminPass.trim() || inboxLoading) return;
    setInboxLoading(true);
    setError('');
    const res = await fetchAdminOtpInbox({
      adminUsername: adminUser.trim(),
      adminPassword: adminPass,
    });
    setInboxLoading(false);
    if (!res.ok) {
      setError(res.error || 'Password Akun Administrator salah.');
      return;
    }
    const found = (res.activeChallenges || []).find((c) => c.challengeId === challengeId) || res.activeChallenges?.[0];
    if (found?.code) {
      setInboxCode(found.code);
      const arr = found.code.split('').slice(0, 6);
      setDigits(arr);
    } else {
      setError('Tidak ditemukan kode OTP aktif. Silakan klik Kirim Ulang OTP.');
    }
  };

  const mm = String(Math.floor(remainingSec / 60)).padStart(2, '0');
  const ss = String(remainingSec % 60).padStart(2, '0');

  return (
    <div
      style={{
        width: '100%',
        maxWidth: '430px',
        background: '#ffffff',
        borderRadius: '22px',
        boxShadow: '0 25px 60px -12px rgba(15, 23, 42, 0.38)',
        border: '1px solid #e2e8f0',
        overflow: 'hidden',
        fontFamily: "-apple-system, BlinkMacSystemFont, 'Inter', sans-serif",
      }}
    >
      {/* Header Banner */}
      <div
        style={{
          background: 'linear-gradient(135deg, #0f172a 0%, #1e293b 100%)',
          color: '#ffffff',
          padding: '18px 20px',
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: '12px',
        }}
      >
        <div style={{ display: 'flex', gap: '12px', alignItems: 'center' }}>
          <div
            style={{
              width: '42px',
              height: '42px',
              borderRadius: '12px',
              background: 'rgba(239, 68, 68, 0.2)',
              border: '1px solid rgba(248, 113, 113, 0.4)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#fca5a5',
              flexShrink: 0,
            }}
          >
            <Lock size={20} />
          </div>
          <div>
            <div style={{ fontSize: '15.5px', fontWeight: 900, letterSpacing: '-0.2px' }}>
              Otorisasi Kode OTP Administrator
            </div>
            <div style={{ fontSize: '11.5px', color: '#94a3b8', marginTop: '2px' }}>
              Sistem Keamanan Berlapis • Anti-Manipulasi Stok &amp; Back-Office
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={onCancel}
          style={{
            width: '30px',
            height: '30px',
            borderRadius: '8px',
            border: 'none',
            background: 'rgba(255,255,255,0.1)',
            color: '#cbd5e1',
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
          }}
          title={cancelLabel}
        >
          <X size={16} />
        </button>
      </div>

      {/* Body */}
      <div style={{ padding: '18px 20px 20px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
        {/* Detail Aksi yang Dikunci */}
        <div
          style={{
            background: '#f8fafc',
            border: '1px solid #e2e8f0',
            borderRadius: '12px',
            padding: '11px 13px',
            fontSize: '12px',
          }}
        >
          <div style={{ color: '#64748b', fontWeight: 700, fontSize: '10.5px', textTransform: 'uppercase' }}>
            PERMINTAAN AKSES OLEH {currentUser?.name?.toUpperCase() || 'KASIR'} ({currentUser?.role || 'Cashier'})
          </div>
          <div style={{ color: '#0f172a', fontWeight: 800, fontSize: '13.5px', marginTop: '3px' }}>
            {actionLabel}
          </div>
        </div>

        {/* Status Pengiriman ke HP Administrator */}
        <div
          style={{
            background: '#eff6ff',
            border: '1px solid #bfdbfe',
            borderRadius: '12px',
            padding: '10px 12px',
            display: 'flex',
            gap: '10px',
            alignItems: 'flex-start',
            fontSize: '12px',
            color: '#1e3a8a',
            lineHeight: 1.45,
          }}
        >
          <Smartphone size={17} color="#2563eb" style={{ flexShrink: 0, marginTop: '2px' }} />
          <div>
            <strong>Kode OTP 6 digit telah dikirim otomatis</strong> ke Akun Administrator &amp; Notifikasi Handphone Administrator
            {pushMeta.sent > 0 ? ` (${pushMeta.sent} HP Admin menerima Push)` : ''}.
            <div style={{ fontSize: '11px', color: '#3b82f6', marginTop: '2px' }}>
              Masukkan 6 angka OTP di bawah atau minta Administrator menekan <strong>Setujui</strong> di HP-nya.
            </div>
          </div>
        </div>

        {remoteApprovedBy ? (
          <div
            style={{
              background: '#ecfdf5',
              border: '1.5px solid #34d399',
              borderRadius: '14px',
              padding: '16px',
              textAlign: 'center',
              color: '#065f46',
            }}
          >
            <CheckCircle2 size={28} color="#10b981" style={{ margin: '0 auto 6px' }} />
            <div style={{ fontWeight: 900, fontSize: '14.5px' }}>Disetujui dari HP oleh {remoteApprovedBy}!</div>
            <div style={{ fontSize: '12px', marginTop: '2px' }}>Membuka kunci akses...</div>
          </div>
        ) : (
          <>
            {/* Input 6 Kotak Digit OTP */}
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '7px' }}>
                <span style={{ fontSize: '12px', fontWeight: 800, color: '#334155' }}>Masukkan 6 Digit Kode OTP</span>
                <span
                  style={{
                    fontSize: '11.5px',
                    fontWeight: 800,
                    fontFamily: 'monospace',
                    color: remainingSec <= 30 ? '#dc2626' : '#059669',
                  }}
                >
                  {isSending ? 'Mengirim...' : remainingSec > 0 ? `Berlaku ${mm}:${ss}` : 'Kedaluwarsa'}
                </span>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(6, 1fr)', gap: '8px' }}>
                {digits.map((d, idx) => (
                  <input
                    key={idx}
                    ref={(el) => {
                      inputRefs.current[idx] = el;
                    }}
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    value={d}
                    disabled={isSending || isVerifying}
                    onChange={(e) => handleDigitChange(idx, e.target.value)}
                    onKeyDown={(e) => handleKeyDown(idx, e)}
                    style={{
                      width: '100%',
                      height: '50px',
                      textAlign: 'center',
                      fontSize: '21px',
                      fontWeight: 900,
                      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                      borderRadius: '12px',
                      border: d ? '2px solid #0f172a' : '1.5px solid #cbd5e1',
                      background: d ? '#f8fafc' : '#ffffff',
                      color: '#0f172a',
                      outline: 'none',
                      boxSizing: 'border-box',
                    }}
                  />
                ))}
              </div>
            </div>

            {error && (
              <div
                style={{
                  background: '#fef2f2',
                  border: '1px solid #fecaca',
                  color: '#b91c1c',
                  borderRadius: '10px',
                  padding: '9px 12px',
                  fontSize: '12px',
                  fontWeight: 700,
                  display: 'flex',
                  alignItems: 'center',
                  gap: '7px',
                }}
              >
                <ShieldAlert size={15} style={{ flexShrink: 0 }} />
                <span>{error}</span>
              </div>
            )}

            {/* Tombol Verifikasi & Kirim Ulang */}
            <div style={{ display: 'flex', gap: '8px' }}>
              <button
                type="button"
                onClick={onCancel}
                style={{
                  height: '42px',
                  padding: '0 14px',
                  borderRadius: '11px',
                  border: '1px solid #cbd5e1',
                  background: '#ffffff',
                  color: '#475569',
                  fontWeight: 800,
                  fontSize: '12.5px',
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '5px',
                }}
              >
                <ArrowLeft size={14} /> {cancelLabel}
              </button>

              <button
                type="button"
                disabled={isSending || resendCooldown > 0}
                onClick={() => void requestNewOtp()}
                style={{
                  height: '42px',
                  padding: '0 12px',
                  borderRadius: '11px',
                  border: '1px solid #cbd5e1',
                  background: '#f8fafc',
                  color: resendCooldown > 0 ? '#94a3b8' : '#0f172a',
                  fontWeight: 700,
                  fontSize: '12px',
                  cursor: resendCooldown > 0 ? 'not-allowed' : 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '5px',
                }}
              >
                <RefreshCw size={13} />
                {resendCooldown > 0 ? `${resendCooldown}d` : 'Kirim Ulang'}
              </button>

              <button
                type="button"
                disabled={digits.join('').length !== 6 || isVerifying}
                onClick={() => void submitVerify(digits.join(''))}
                style={{
                  flex: 1,
                  height: '42px',
                  borderRadius: '11px',
                  border: 'none',
                  background: digits.join('').length === 6 ? '#da291c' : '#94a3b8',
                  color: '#ffffff',
                  fontWeight: 900,
                  fontSize: '13px',
                  cursor: digits.join('').length === 6 ? 'pointer' : 'not-allowed',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '6px',
                }}
              >
                <KeyRound size={15} />
                {isVerifying ? 'Memverifikasi...' : 'Verifikasi OTP'}
              </button>
            </div>

            {/* Akses Kotak Masuk OTP Akun Administrator (Khurat jika HP Admin sedang mati, wajib Password Admin!) */}
            <div style={{ borderTop: '1px solid #f1f5f9', paddingTop: '10px' }}>
              <button
                type="button"
                onClick={() => setShowAdminLoginInbox((v) => !v)}
                style={{
                  background: 'none',
                  border: 'none',
                  padding: 0,
                  color: '#64748b',
                  fontSize: '11.5px',
                  fontWeight: 700,
                  cursor: 'pointer',
                  textDecoration: 'underline',
                }}
              >
                {showAdminLoginInbox
                  ? 'Tutup Kotak Masuk Akun Administrator'
                  : 'HP sedang tidak aktif? Lihat OTP via Login Akun Administrator'}
              </button>

              {showAdminLoginInbox && (
                <form
                  onSubmit={handleCheckAdminInbox}
                  style={{
                    marginTop: '8px',
                    background: '#f8fafc',
                    border: '1px solid #e2e8f0',
                    borderRadius: '11px',
                    padding: '10px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '7px',
                  }}
                >
                  <div style={{ fontSize: '11px', color: '#475569', fontWeight: 700 }}>
                    Verifikasi Kredensial Akun Role <strong>Admin</strong>:
                  </div>
                  <div style={{ display: 'flex', gap: '6px' }}>
                    <input
                      type="text"
                      value={adminUser}
                      onChange={(e) => setAdminUser(e.target.value)}
                      placeholder="Username Admin"
                      style={{
                        width: '120px',
                        height: '34px',
                        borderRadius: '8px',
                        border: '1px solid #cbd5e1',
                        padding: '0 9px',
                        fontSize: '12px',
                      }}
                    />
                    <div style={{ position: 'relative', flex: 1 }}>
                      <input
                        type={showPass ? 'text' : 'password'}
                        value={adminPass}
                        onChange={(e) => setAdminPass(e.target.value)}
                        placeholder="Password Administrator"
                        style={{
                          width: '100%',
                          height: '34px',
                          borderRadius: '8px',
                          border: '1px solid #cbd5e1',
                          padding: '0 30px 0 9px',
                          fontSize: '12px',
                          boxSizing: 'border-box',
                        }}
                      />
                      <button
                        type="button"
                        onClick={() => setShowPass((s) => !s)}
                        style={{
                          position: 'absolute',
                          right: '6px',
                          top: '50%',
                          transform: 'translateY(-50%)',
                          background: 'none',
                          border: 'none',
                          color: '#64748b',
                          cursor: 'pointer',
                          padding: 0,
                        }}
                      >
                        {showPass ? <EyeOff size={14} /> : <Eye size={14} />}
                      </button>
                    </div>
                    <button
                      type="submit"
                      disabled={inboxLoading || !adminPass}
                      style={{
                        height: '34px',
                        padding: '0 11px',
                        borderRadius: '8px',
                        border: 'none',
                        background: '#0f172a',
                        color: '#fff',
                        fontSize: '11.5px',
                        fontWeight: 800,
                        cursor: 'pointer',
                      }}
                    >
                      {inboxLoading ? '...' : 'Lihat OTP'}
                    </button>
                  </div>
                  {inboxCode && (
                    <div
                      style={{
                        background: '#ecfdf5',
                        border: '1px solid #86efac',
                        borderRadius: '8px',
                        padding: '6px 10px',
                        fontSize: '12px',
                        color: '#065f46',
                        fontWeight: 800,
                      }}
                    >
                      Kode OTP Akun Admin: <strong style={{ fontFamily: 'monospace', fontSize: '14px' }}>{inboxCode}</strong> (otomatis terisi, klik Verifikasi OTP)
                    </div>
                  )}
                </form>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
};

/** Global Modal untuk setiap aksi mutasi stok / harga / perubahan data */
export const AdminOtpGateModal: React.FC = () => {
  const [prompt, setPrompt] = useState<OtpPromptRequest | null>(null);

  useEffect(() => {
    return subscribeOtpPrompt(setPrompt);
  }, []);

  if (!prompt || typeof document === 'undefined') return null;

  return createPortal(
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 100999,
        background: 'rgba(15, 23, 42, 0.72)',
        backdropFilter: 'blur(6px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px',
      }}
    >
      <AdminOtpChallengeCard
        key={prompt.id}
        scope={prompt.scope}
        actionLabel={prompt.actionLabel}
        onVerified={() => resolveActiveOtpPrompt(true)}
        onCancel={() => resolveActiveOtpPrompt(false)}
      />
    </div>,
    document.body
  );
};

export default AdminOtpGateModal;

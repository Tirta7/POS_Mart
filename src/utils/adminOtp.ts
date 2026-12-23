// =============================================================================
// Admin OTP Authorization Engine (Gaya ENKA TEXTILE)
// - Mengunci akses masuk ke halaman Back-Office (/backoffice/*)
// - Mengunci setiap edit data stok, ubah harga, hapus produk, restock, opname, & perubahan sensitif
// - Otomatis mengirim 6-digit OTP ke Akun Administrator & Push Notifikasi HP Administrator
// =============================================================================
import { useAuthStore } from '../store/useAuthStore';

export type OtpScope = 'BACKOFFICE_ACCESS' | 'DATA_MUTATION';

export interface OtpSecurityConfig {
  requireOtpForBackoffice: boolean;
  requireOtpForStockMutation: boolean;
  backofficeSessionMinutes: number;
  mutationGraceMinutes: number;
}

export interface ActiveOtpChallenge {
  challengeId: string;
  code: string;
  scope: OtpScope;
  actionLabel: string;
  requesterName: string;
  requesterRole: string;
  requesterDeviceId?: string;
  status: string;
  createdAt: string;
  expiresAt: number;
}

export interface OtpPromptRequest {
  id: string;
  scope: OtpScope;
  actionLabel: string;
  resolve: (granted: boolean) => void;
}

const HEADERS = {
  'Content-Type': 'application/json',
  'x-tenant-id': 'TID-DEMO-123',
};

const DEVICE_UID_KEY = 'pos_device_uid_v1';
const BO_GRANT_KEY = 'pos_otp_bo_grant_v1';
const MUT_GRANT_KEY = 'pos_otp_mut_grant_v1';
const CFG_CACHE_KEY = 'pos_otp_cfg_cache_v1';

export const DEFAULT_OTP_SECURITY_CONFIG: OtpSecurityConfig = {
  requireOtpForBackoffice: true,
  requireOtpForStockMutation: true,
  backofficeSessionMinutes: 30,
  mutationGraceMinutes: 0,
};

export function getClientDeviceId(): string {
  try {
    let uid = localStorage.getItem(DEVICE_UID_KEY);
    if (!uid) {
      uid = 'DEV-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 9);
      localStorage.setItem(DEVICE_UID_KEY, uid);
    }
    return uid;
  } catch {
    return 'DEV-FALLBACK';
  }
}

interface StoredGrant {
  token: string;
  expiresAt: number;
}

function readGrant(storageKey: string): StoredGrant | null {
  try {
    const raw = sessionStorage.getItem(storageKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredGrant;
    if (!parsed?.token || Number(parsed.expiresAt) <= Date.now()) {
      sessionStorage.removeItem(storageKey);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function saveOtpGrant(scope: OtpScope, token: string, expiresAt: number, singleUse: boolean) {
  try {
    if (scope === 'BACKOFFICE_ACCESS') {
      sessionStorage.setItem(BO_GRANT_KEY, JSON.stringify({ token, expiresAt }));
      window.dispatchEvent(new CustomEvent('pos:bo-otp-changed'));
    } else if (!singleUse && expiresAt > Date.now() + 20_000) {
      sessionStorage.setItem(MUT_GRANT_KEY, JSON.stringify({ token, expiresAt }));
    }
  } catch {
    // ignore storage errors
  }
}

export function hasValidBackofficeOtp(): boolean {
  return Boolean(readGrant(BO_GRANT_KEY));
}

export function hasValidMutationOtp(): boolean {
  return Boolean(readGrant(MUT_GRANT_KEY));
}

export function revokeBackofficeOtp() {
  try {
    sessionStorage.removeItem(BO_GRANT_KEY);
    sessionStorage.removeItem(MUT_GRANT_KEY);
    window.dispatchEvent(new CustomEvent('pos:bo-otp-changed'));
  } catch {
    // ignore
  }
}

export function loadCachedOtpConfig(): OtpSecurityConfig {
  try {
    const raw = localStorage.getItem(CFG_CACHE_KEY);
    if (!raw) return DEFAULT_OTP_SECURITY_CONFIG;
    return { ...DEFAULT_OTP_SECURITY_CONFIG, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_OTP_SECURITY_CONFIG;
  }
}

export async function fetchOtpSecurityConfig(): Promise<OtpSecurityConfig> {
  try {
    const res = await fetch('/api/saas/otp/config', { headers: HEADERS });
    if (!res.ok) return loadCachedOtpConfig();
    const data = await res.json();
    const cfg: OtpSecurityConfig = { ...DEFAULT_OTP_SECURITY_CONFIG, ...(data?.config || {}) };
    localStorage.setItem(CFG_CACHE_KEY, JSON.stringify(cfg));
    return cfg;
  } catch {
    return loadCachedOtpConfig();
  }
}

export async function updateOtpSecurityConfig(patch: Partial<OtpSecurityConfig>): Promise<{ ok: boolean; config?: OtpSecurityConfig }> {
  try {
    const res = await fetch('/api/saas/otp/config', {
      method: 'PUT',
      headers: HEADERS,
      body: JSON.stringify(patch),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.ok) return { ok: false };
    const cfg: OtpSecurityConfig = { ...DEFAULT_OTP_SECURITY_CONFIG, ...(data.config || {}) };
    localStorage.setItem(CFG_CACHE_KEY, JSON.stringify(cfg));
    return { ok: true, config: cfg };
  } catch {
    return { ok: false };
  }
}

export async function requestOtpChallengeOnServer(params: {
  scope: OtpScope;
  actionLabel: string;
}): Promise<{
  ok: boolean;
  challengeId?: string;
  expiresAt?: number;
  pushSent?: number;
  pushTotal?: number;
  error?: string;
}> {
  try {
    const user = useAuthStore.getState().currentUser;
    const res = await fetch('/api/saas/otp/request', {
      method: 'POST',
      headers: HEADERS,
      body: JSON.stringify({
        scope: params.scope,
        actionLabel: params.actionLabel,
        requesterId: user?.id || '',
        requesterName: user?.name || 'Kasir',
        requesterRole: user?.role || 'Cashier',
        requesterDeviceId: getClientDeviceId(),
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.ok) {
      return { ok: false, error: data?.error || 'Gagal meminta kode OTP ke server.' };
    }
    return data;
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Gagal menghubungi server OTP.' };
  }
}

export async function verifyOtpCodeOnServer(params: {
  challengeId: string;
  code: string;
}): Promise<{
  ok: boolean;
  scope?: OtpScope;
  grantToken?: string;
  grantExpiresAt?: number;
  singleUse?: boolean;
  error?: string;
}> {
  try {
    const res = await fetch('/api/saas/otp/verify', {
      method: 'POST',
      headers: HEADERS,
      body: JSON.stringify(params),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.ok) {
      return { ok: false, error: data?.error || 'Kode OTP tidak valid.' };
    }
    return data;
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Gagal memverifikasi OTP.' };
  }
}

export async function fetchAdminOtpInbox(creds: {
  adminUsername: string;
  adminPassword: string;
}): Promise<{
  ok: boolean;
  adminName?: string;
  activeChallenges?: ActiveOtpChallenge[];
  recentLogs?: any[];
  error?: string;
}> {
  try {
    const res = await fetch('/api/saas/otp/admin-inbox', {
      method: 'POST',
      headers: HEADERS,
      body: JSON.stringify(creds),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.ok) {
      return { ok: false, error: data?.error || 'Password Administrator salah.' };
    }
    return data;
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Gagal membuka kotak masuk OTP.' };
  }
}

export async function sendAdminRemoteOtpDecision(params: {
  challengeId: string;
  decision: 'APPROVE' | 'REJECT';
  adminUsername: string;
  adminPassword: string;
}): Promise<{ ok: boolean; status?: string; error?: string }> {
  try {
    const res = await fetch('/api/saas/otp/remote-decision', {
      method: 'POST',
      headers: HEADERS,
      body: JSON.stringify(params),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.ok) {
      return { ok: false, error: data?.error || 'Gagal memproses keputusan OTP.' };
    }
    return data;
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Koneksi ke server gagal.' };
  }
}

// =============================================================================
// Global Modal Dispatcher: memanggil popup OTP dari fungsi manapun via Promise
// =============================================================================
type PromptListener = (req: OtpPromptRequest | null) => void;
let activePrompt: OtpPromptRequest | null = null;
const listeners = new Set<PromptListener>();

export function subscribeOtpPrompt(fn: PromptListener) {
  listeners.add(fn);
  fn(activePrompt);
  return () => {
    listeners.delete(fn);
  };
}

export function resolveActiveOtpPrompt(granted: boolean) {
  const cur = activePrompt;
  activePrompt = null;
  listeners.forEach((fn) => fn(null));
  if (cur) cur.resolve(granted);
}

export async function ensureAdminOtp(params: {
  scope: OtpScope;
  actionLabel: string;
}): Promise<boolean> {
  const cfg = await fetchOtpSecurityConfig();
  if (params.scope === 'BACKOFFICE_ACCESS') {
    if (!cfg.requireOtpForBackoffice) return true;
    if (hasValidBackofficeOtp()) return true;
  } else {
    if (!cfg.requireOtpForStockMutation) return true;
    if (cfg.mutationGraceMinutes > 0 && hasValidMutationOtp()) return true;
  }

  // Jika sedang ada popup OTP yang terbuka, batalkan yang lama terlebih dahulu
  if (activePrompt) {
    activePrompt.resolve(false);
  }

  return new Promise<boolean>((resolve) => {
    const req: OtpPromptRequest = {
      id: 'PROMPT-' + Date.now(),
      scope: params.scope,
      actionLabel: params.actionLabel,
      resolve,
    };
    activePrompt = req;
    listeners.forEach((fn) => fn(req));
  });
}

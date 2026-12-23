/**
 * Client API & Helpers untuk Sistem Absensi QR Dinamis (Rotating 30s)
 * serta Buka Shift (Kas Fisik Fleksibel) & Wajib Laporan Tutup Buku Per Shift.
 */

export interface ShiftConfig {
  requireOpeningCash: boolean;
  requireClosingReport: boolean;
  qrRotationSeconds: number;
}

export interface RotatingQrPayload {
  token: string;
  window: number;
  expiresAt: number;
  secondsRemaining: number;
  rotationSeconds: number;
}

export interface AttendanceRecord {
  id: string;
  dateStr: string;
  employeeId: string;
  employeeName: string;
  employeeRole?: string;
  shiftCode?: string;
  checkInAt: string;
  checkOutAt: string | null;
  durationMinutes: number;
  lateMinutes: number;
  status: 'TEPAT_WAKTU' | 'TERLAMBAT';
  method: 'DYNAMIC_QR' | 'MANUAL_ADMIN';
  checkOutMethod?: 'DYNAMIC_QR' | 'MANUAL_ADMIN';
  note?: string;
  checkOutNote?: string;
}

export interface ShiftSessionSummary {
  openingCash: number;
  cashSales: number;
  nonCashSales: number;
  totalSales: number;
  cashExpenses: number;
  expectedCash: number;
  actualCash: number;
  cashVariance: number;
  transactionCount: number;
  voidCount: number;
  totalDiscount: number;
  methodBreakdown: Record<string, number>;
}

export interface ShiftSession {
  id: string;
  docNo: string;
  status: 'OPEN' | 'CLOSED';
  employeeId: string;
  employeeName: string;
  shiftLabel: string;
  openedAt: string;
  closedAt: string | null;
  closedBy?: string;
  openingCash: number;
  skipCashInput?: boolean;
  openNote?: string;
  closeNote?: string;
  summary?: ShiftSessionSummary;
}

const TENANT_HEADERS = {
  'Content-Type': 'application/json',
  'x-tenant-id': 'TID-DEMO-123',
};

const DEFAULT_CFG: ShiftConfig = {
  requireOpeningCash: false,
  requireClosingReport: true,
  qrRotationSeconds: 30,
};

export async function fetchRotatingQrToken(): Promise<RotatingQrPayload | null> {
  try {
    const res = await fetch('/api/saas/attendance/qr-token', { headers: TENANT_HEADERS });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export async function fetchAttendanceLogs(): Promise<{ logs: AttendanceRecord[]; config: ShiftConfig }> {
  try {
    const res = await fetch('/api/saas/attendance', { headers: TENANT_HEADERS });
    if (res.ok) {
      const data = await res.json();
      return {
        logs: Array.isArray(data?.logs) ? data.logs : [],
        config: { ...DEFAULT_CFG, ...(data?.config || {}) },
      };
    }
  } catch {
    // ignore
  }
  return { logs: [], config: DEFAULT_CFG };
}

export async function submitAttendanceScan(payload: {
  qrToken?: string;
  employeeId: string;
  employeeName: string;
  employeeRole?: string;
  shiftCode?: string;
  action?: 'IN' | 'OUT';
  note?: string;
  bypassQr?: boolean;
}): Promise<{ ok: boolean; action?: 'IN' | 'OUT'; record?: AttendanceRecord; logs?: AttendanceRecord[]; error?: string }> {
  try {
    const res = await fetch('/api/saas/attendance/scan', {
      method: 'POST',
      headers: TENANT_HEADERS,
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, error: data?.error || 'Gagal mencatat absensi.' };
    }
    return { ok: true, action: data.action, record: data.record, logs: data.logs };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Koneksi ke server terputus.' };
  }
}

export async function fetchShiftsFromServer(): Promise<{
  sessions: ShiftSession[];
  activeShift: ShiftSession | null;
  config: ShiftConfig;
}> {
  try {
    const res = await fetch('/api/saas/shifts', { headers: TENANT_HEADERS });
    if (res.ok) {
      const data = await res.json();
      return {
        sessions: Array.isArray(data?.sessions) ? data.sessions : [],
        activeShift: data?.activeShift || null,
        config: { ...DEFAULT_CFG, ...(data?.config || {}) },
      };
    }
  } catch {
    // ignore
  }
  return { sessions: [], activeShift: null, config: DEFAULT_CFG };
}

export async function updateShiftConfigOnServer(
  patch: Partial<ShiftConfig>
): Promise<{ ok: boolean; config?: ShiftConfig; error?: string }> {
  try {
    const res = await fetch('/api/saas/shifts/config', {
      method: 'PUT',
      headers: TENANT_HEADERS,
      body: JSON.stringify(patch),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: data?.error || 'Gagal menyimpan pengaturan shift.' };
    return { ok: true, config: data.config };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Gagal menghubungi server.' };
  }
}

export async function openShiftOnServer(payload: {
  employeeId: string;
  employeeName: string;
  shiftLabel: string;
  openingCash: number;
  skipCashInput?: boolean;
  note?: string;
}): Promise<{ ok: boolean; session?: ShiftSession; sessions?: ShiftSession[]; error?: string }> {
  try {
    const res = await fetch('/api/saas/shifts/open', {
      method: 'POST',
      headers: TENANT_HEADERS,
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: data?.error || 'Gagal membuka shift.' };
    return { ok: true, session: data.session, sessions: data.sessions };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Gagal menghubungi server.' };
  }
}

export async function closeShiftOnServer(
  shiftId: string,
  payload: {
    actualCash: number;
    closedBy: string;
    note?: string;
    cashSales: number;
    nonCashSales: number;
    totalSales: number;
    cashExpenses: number;
    transactionCount: number;
    voidCount: number;
    totalDiscount: number;
    methodBreakdown: Record<string, number>;
  }
): Promise<{ ok: boolean; session?: ShiftSession; sessions?: ShiftSession[]; error?: string }> {
  try {
    const res = await fetch(`/api/saas/shifts/${encodeURIComponent(shiftId)}/close`, {
      method: 'POST',
      headers: TENANT_HEADERS,
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: data?.error || 'Gagal menutup buku shift.' };
    return { ok: true, session: data.session, sessions: data.sessions };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Gagal menghubungi server.' };
  }
}

/** Hitung ringkasan keuangan real-time untuk shift yang sedang berjalan */
export function computeLiveShiftFinancials(
  shift: ShiftSession,
  sales: Array<{
    date: string;
    total: number;
    status?: string;
    paymentMethod?: string;
    discount?: number;
    paidAmount?: number;
  }>,
  expenses: Array<{ date: string; amount: number; createdAt?: string }> = []
) {
  const startMs = new Date(shift.openedAt).getTime();
  const endMs = shift.closedAt ? new Date(shift.closedAt).getTime() : Date.now() + 60000;

  let cashSales = 0;
  let nonCashSales = 0;
  let totalSales = 0;
  let transactionCount = 0;
  let voidCount = 0;
  let totalDiscount = 0;
  const methodBreakdown: Record<string, number> = {};

  sales.forEach((s) => {
    const ms = new Date(s.date).getTime();
    if (!Number.isFinite(ms) || ms < startMs || ms > endMs) return;
    if (s.status === 'VOID') {
      voidCount += 1;
      return;
    }
    transactionCount += 1;
    const method = String(s.paymentMethod || 'TUNAI').toUpperCase();
    const paid = s.paidAmount != null ? Number(s.paidAmount) : Number(s.total) || 0;
    const tot = Number(s.total) || 0;
    totalSales += tot;
    totalDiscount += Number(s.discount) || 0;
    methodBreakdown[method] = (methodBreakdown[method] || 0) + paid;
    if (method === 'TUNAI' || method === 'CASH') {
      cashSales += paid;
    } else if (method !== 'KUPON') {
      nonCashSales += paid;
    }
  });

  // Pengeluaran operasional selama shift berlangsung
  let cashExpenses = 0;
  const openDateStr = shift.openedAt.slice(0, 10);
  expenses.forEach((e) => {
    const ms = e.createdAt ? new Date(e.createdAt).getTime() : NaN;
    if (Number.isFinite(ms)) {
      if (ms >= startMs && ms <= endMs) cashExpenses += Number(e.amount) || 0;
    } else if (e.date === openDateStr) {
      cashExpenses += Number(e.amount) || 0;
    }
  });

  const openingCash = Number(shift.openingCash) || 0;
  const expectedCash = Math.max(0, openingCash + cashSales - cashExpenses);

  return {
    openingCash,
    cashSales,
    nonCashSales,
    totalSales,
    cashExpenses,
    expectedCash,
    transactionCount,
    voidCount,
    totalDiscount,
    methodBreakdown,
  };
}

import type { SalesTransaction } from '../types';
import type { OperationalExpense } from './expenses';

export interface CashAccount {
  id: string;
  name: string;
  type: 'CASH' | 'BANK' | 'EWALLET';
  bankName?: string;
  accountNumber?: string;
  initialBalance: number;
  startDate: string; // YYYY-MM-DD (transaksi mulai tanggal ini ikut dihitung ke saldo)
  autoMethods: string[]; // ['TUNAI', 'QRIS', 'DEBIT', 'TRANSFER']
  color: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface CashManualEntry {
  id: string;
  date: string; // YYYY-MM-DD
  type: 'TRANSFER' | 'DEPOSIT' | 'WITHDRAW';
  fromAccountId?: string | null;
  toAccountId?: string | null;
  amount: number;
  title: string;
  note?: string;
  createdAt?: string;
}

export interface AccountLedgerRow {
  id: string;
  date: string;
  timestamp: number;
  accountId: string;
  accountName: string;
  source: 'SALDO_AWAL' | 'PENJUALAN' | 'PENGELUARAN' | 'TRANSFER' | 'MODAL' | 'PRIVE';
  title: string;
  note?: string;
  credit: number; // Uang masuk (+)
  debit: number;  // Uang keluar (-)
  runningBalance: number;
  manualEntryId?: string;
}

export interface AccountBalanceSummary {
  account: CashAccount;
  totalIn: number;
  totalOut: number;
  currentBalance: number;
  txCount: number;
}

export const AUTO_PAYMENT_METHODS = [
  { id: 'TUNAI', label: 'Tunai (Cash)' },
  { id: 'QRIS', label: 'QRIS' },
  { id: 'DEBIT', label: 'Debit / EDC' },
  { id: 'TRANSFER', label: 'Transfer Bank' },
] as const;

export const ACCOUNT_COLORS = [
  '#2563eb', '#16a34a', '#7c3aed', '#dc2626', '#ea580c', '#0d9488', '#0f172a'
];

const ACCOUNTS_KEY = 'pos_mart_cash_accounts_v1';
const ENTRIES_KEY = 'pos_mart_cash_entries_v1';

function getHeaders(): Record<string, string> {
  const token = typeof localStorage !== 'undefined' ? localStorage.getItem('pos_token') : null;
  const tenantId = typeof localStorage !== 'undefined' ? localStorage.getItem('pos_tenant_id') : null;
  const h: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-tenant-id': tenantId || 'TID-DEMO-123',
  };
  if (token) h['Authorization'] = `Bearer ${token}`;
  return h;
}

export function loadLocalCashData(): { accounts: CashAccount[]; entries: CashManualEntry[] } {
  try {
    const a = JSON.parse(localStorage.getItem(ACCOUNTS_KEY) || '[]');
    const e = JSON.parse(localStorage.getItem(ENTRIES_KEY) || '[]');
    return {
      accounts: Array.isArray(a) ? a : [],
      entries: Array.isArray(e) ? e : [],
    };
  } catch {
    return { accounts: [], entries: [] };
  }
}

export function saveLocalCashData(accounts?: CashAccount[], entries?: CashManualEntry[]): void {
  try {
    if (accounts) localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(accounts));
    if (entries) localStorage.setItem(ENTRIES_KEY, JSON.stringify(entries));
  } catch {}
}

export async function fetchCashDataFromServer(): Promise<{ accounts: CashAccount[]; entries: CashManualEntry[] }> {
  try {
    const res = await fetch('/api/saas/cash-accounts', { headers: getHeaders() });
    if (!res.ok) return loadLocalCashData();
    const data = await res.json();
    const accounts = Array.isArray(data?.accounts) ? data.accounts : [];
    const entries = Array.isArray(data?.entries) ? data.entries : [];
    saveLocalCashData(accounts, entries);
    return { accounts, entries };
  } catch {
    return loadLocalCashData();
  }
}

export async function createCashAccountOnServer(
  payload: Omit<CashAccount, 'id' | 'createdAt' | 'updatedAt'>
): Promise<CashAccount[]> {
  try {
    const res = await fetch('/api/saas/cash-accounts', {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error('Gagal menambah rekening');
    const data = await res.json();
    const accounts = Array.isArray(data?.accounts) ? data.accounts : [];
    saveLocalCashData(accounts);
    return accounts;
  } catch {
    const local = loadLocalCashData();
    const next = [...local.accounts, { ...payload, id: `ACC-LOCAL-${Date.now()}`, createdAt: new Date().toISOString() }];
    saveLocalCashData(next);
    return next;
  }
}

export async function updateCashAccountOnServer(
  id: string,
  payload: Partial<CashAccount>
): Promise<CashAccount[]> {
  try {
    const res = await fetch(`/api/saas/cash-accounts/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: getHeaders(),
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error('Gagal mengubah rekening');
    const data = await res.json();
    const accounts = Array.isArray(data?.accounts) ? data.accounts : [];
    saveLocalCashData(accounts);
    return accounts;
  } catch {
    const local = loadLocalCashData();
    const next = local.accounts.map(a => (a.id === id ? { ...a, ...payload } : a));
    saveLocalCashData(next);
    return next;
  }
}

export async function deleteCashAccountOnServer(id: string): Promise<CashAccount[]> {
  try {
    const res = await fetch(`/api/saas/cash-accounts/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: getHeaders(),
    });
    if (!res.ok) throw new Error('Gagal menghapus rekening');
    const data = await res.json();
    const accounts = Array.isArray(data?.accounts) ? data.accounts : [];
    saveLocalCashData(accounts);
    return accounts;
  } catch {
    const local = loadLocalCashData();
    const next = local.accounts.filter(a => a.id !== id);
    saveLocalCashData(next);
    return next;
  }
}

export async function createCashEntryOnServer(
  payload: Omit<CashManualEntry, 'id' | 'createdAt'>
): Promise<CashManualEntry[]> {
  try {
    const res = await fetch('/api/saas/cash-entries', {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error('Gagal menyimpan mutasi');
    const data = await res.json();
    const entries = Array.isArray(data?.entries) ? data.entries : [];
    saveLocalCashData(undefined, entries);
    return entries;
  } catch {
    const local = loadLocalCashData();
    const next = [{ ...payload, id: `CSH-LOCAL-${Date.now()}`, createdAt: new Date().toISOString() }, ...local.entries];
    saveLocalCashData(undefined, next);
    return next;
  }
}

export async function deleteCashEntryOnServer(id: string): Promise<CashManualEntry[]> {
  try {
    const res = await fetch(`/api/saas/cash-entries/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: getHeaders(),
    });
    if (!res.ok) throw new Error('Gagal menghapus mutasi');
    const data = await res.json();
    const entries = Array.isArray(data?.entries) ? data.entries : [];
    saveLocalCashData(undefined, entries);
    return entries;
  } catch {
    const local = loadLocalCashData();
    const next = local.entries.filter(e => e.id !== id);
    saveLocalCashData(undefined, next);
    return next;
  }
}

function normalizeMethod(raw?: string): string {
  const s = String(raw || '').toUpperCase();
  if (s.includes('QRIS') || s.includes('EWALLET') || s.includes('DANA') || s.includes('GOPAY')) return 'QRIS';
  if (s.includes('DEBIT') || s.includes('EDC') || s.includes('KARTU')) return 'DEBIT';
  if (s.includes('TRANSFER') || s.includes('BANK') || s.includes('BCA') || s.includes('BRI') || s.includes('MANDIRI')) return 'TRANSFER';
  if (s.includes('TUNAI') || s.includes('CASH') || s.includes('KAS')) return 'TUNAI';
  return 'TUNAI';
}

function toYmd(val?: string | Date): string {
  if (!val) return '';
  const d = new Date(val);
  if (isNaN(d.getTime())) return String(val).slice(0, 10);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Menghitung saldo real-time seluruh rekening (mendukung 1, 5, atau lebih rekening sekaligus)
 * serta buku mutasi lengkap: Saldo Awal + Penjualan POS + Pengeluaran + Transfer/Modal/Prive.
 */
export function computeAccountsLedger(
  accounts: CashAccount[],
  manualEntries: CashManualEntry[],
  sales: SalesTransaction[],
  expenses: OperationalExpense[]
): {
  summaries: AccountBalanceSummary[];
  ledgerRows: AccountLedgerRow[];
  totalBalanceAll: number;
} {
  const accMap = new Map(accounts.map(a => [a.id, a]));
  const rawEvents: Omit<AccountLedgerRow, 'runningBalance'>[] = [];

  // Helper cari rekening target berdasarkan metode bayar POS
  const findAutoAccount = (methodKey: string): CashAccount | undefined => {
    return accounts.find(a => Array.isArray(a.autoMethods) && a.autoMethods.includes(methodKey));
  };

  // 1. Saldo Awal setiap rekening
  for (const acc of accounts) {
    const d = acc.startDate || '2020-01-01';
    rawEvents.push({
      id: `INIT-${acc.id}`,
      date: d,
      timestamp: new Date(`${d}T00:00:00`).getTime() - 1000,
      accountId: acc.id,
      accountName: acc.name,
      source: 'SALDO_AWAL',
      title: `Saldo Awal ${acc.name}`,
      note: acc.bankName ? `${acc.bankName}${acc.accountNumber ? ' • ' + acc.accountNumber : ''}` : 'Saldo awal pencatatan',
      credit: Number(acc.initialBalance || 0),
      debit: 0,
    });
  }

  // 2. Transaksi Penjualan POS (non-VOID & sudah ada pembayaran masuk)
  for (const s of sales) {
    if (s.status === 'VOID') continue;
    const paid = s.paymentStatus === 'PAID'
      ? Number(s.total || s.subtotal || 0)
      : Number(s.paidAmount || 0);
    if (!(paid > 0)) continue;

    const mKey = normalizeMethod(s.paymentMethod);
    // Prioritaskan rekening spesifik yang dipilih kasir via tag [ACC:<id>] pada catatan transaksi
    const accMatch = String((s as any).notes || '').match(/\[ACC:([^\]]+)\]/i);
    const explicitAcc = accMatch ? accMap.get(accMatch[1].trim()) : undefined;
    const targetAcc = explicitAcc || findAutoAccount(mKey);
    if (!targetAcc) continue;

    const txDate = toYmd(s.date);
    if (targetAcc.startDate && txDate && txDate < targetAcc.startDate) continue;

    const fullInvoiceNo = (s as any).receiptNumber || (s as any).receiptNo || s.id;
    const notesStr = String((s as any).notes || '');
    const tMatch = notesStr.match(/\[(?:TENDERED|BAYAR):(\d+)\]/i);
    const cMatch = notesStr.match(/\[(?:CHANGE|KEMBALIAN):(\d+)\]/i);
    const tenderedVal = s.tendered != null ? Number(s.tendered) : (tMatch ? Number(tMatch[1]) : paid);
    const changeVal = s.change != null ? Math.max(0, Number(s.change)) : (cMatch ? Number(cMatch[1]) : Math.max(0, tenderedVal - paid));

    const noteParts: string[] = [];
    if (s.customerName) noteParts.push(`Pelanggan: ${s.customerName}`);
    if (mKey === 'TUNAI') {
      if (changeVal > 0) {
        noteParts.push(`Diterima Rp ${Math.round(tenderedVal).toLocaleString('id-ID')} • Kembali Rp ${Math.round(changeVal).toLocaleString('id-ID')}`);
      } else {
        noteParts.push('Uang Pas');
      }
    }

    rawEvents.push({
      id: `SALE-${s.id}`,
      date: txDate,
      timestamp: new Date(s.date).getTime(),
      accountId: targetAcc.id,
      accountName: targetAcc.name,
      source: 'PENJUALAN',
      title: `Penjualan ${fullInvoiceNo} (${s.paymentMethod || mKey})`,
      note: noteParts.length > 0 ? noteParts.join(' • ') : undefined,
      credit: paid,
      debit: 0,
    });
  }

  // 3. Pengeluaran Operasional
  for (const exp of expenses) {
    const amt = Number(exp.amount || 0);
    if (!(amt > 0)) continue;

    // Jika paymentMethod adalah ID rekening langsung (ACC-...) atau cocok dengan nama rekening, pakai langsung!
    let targetAcc = accMap.get(exp.paymentMethod)
      || accounts.find(a => a.name.toLowerCase() === String(exp.paymentMethod || '').toLowerCase());
    if (!targetAcc) {
      const mKey = normalizeMethod(exp.paymentMethod);
      targetAcc = findAutoAccount(mKey) || accounts[0];
    }
    if (!targetAcc) continue;

    const expDate = (exp.date || '').slice(0, 10);
    if (targetAcc.startDate && expDate && expDate < targetAcc.startDate) continue;

    rawEvents.push({
      id: `EXP-${exp.id}`,
      date: expDate,
      timestamp: new Date(exp.createdAt || `${expDate}T12:00:00`).getTime(),
      accountId: targetAcc.id,
      accountName: targetAcc.name,
      source: 'PENGELUARAN',
      title: `[${exp.category}] ${exp.title}`,
      note: exp.note || (exp.picName ? `PIC: ${exp.picName}` : undefined),
      credit: 0,
      debit: amt,
    });
  }

  // 4. Mutasi Manual (Transfer Antar Rekening, Setor Modal, Tarik Prive)
  for (const entry of manualEntries) {
    const amt = Number(entry.amount || 0);
    if (!(amt > 0)) continue;
    const d = (entry.date || '').slice(0, 10);
    const ts = new Date(entry.createdAt || `${d}T12:00:00`).getTime();

    if (entry.type === 'TRANSFER') {
      const fromAcc = entry.fromAccountId ? accMap.get(entry.fromAccountId) : undefined;
      const toAcc = entry.toAccountId ? accMap.get(entry.toAccountId) : undefined;
      if (fromAcc && (!fromAcc.startDate || !d || d >= fromAcc.startDate)) {
        rawEvents.push({
          id: `TRF-OUT-${entry.id}`,
          date: d,
          timestamp: ts,
          accountId: fromAcc.id,
          accountName: fromAcc.name,
          source: 'TRANSFER',
          title: `${entry.title} → ${toAcc?.name || 'Rekening Lain'}`,
          note: entry.note,
          credit: 0,
          debit: amt,
          manualEntryId: entry.id,
        });
      }
      if (toAcc && (!toAcc.startDate || !d || d >= toAcc.startDate)) {
        rawEvents.push({
          id: `TRF-IN-${entry.id}`,
          date: d,
          timestamp: ts + 1,
          accountId: toAcc.id,
          accountName: toAcc.name,
          source: 'TRANSFER',
          title: `${entry.title} ← ${fromAcc?.name || 'Rekening Lain'}`,
          note: entry.note,
          credit: amt,
          debit: 0,
          manualEntryId: entry.id,
        });
      }
    } else if (entry.type === 'DEPOSIT' && entry.toAccountId) {
      const toAcc = accMap.get(entry.toAccountId);
      if (toAcc && (!toAcc.startDate || !d || d >= toAcc.startDate)) {
        rawEvents.push({
          id: `DEP-${entry.id}`,
          date: d,
          timestamp: ts,
          accountId: toAcc.id,
          accountName: toAcc.name,
          source: 'MODAL',
          title: entry.title || 'Setor Modal',
          note: entry.note,
          credit: amt,
          debit: 0,
          manualEntryId: entry.id,
        });
      }
    } else if (entry.type === 'WITHDRAW' && entry.fromAccountId) {
      const fromAcc = accMap.get(entry.fromAccountId);
      if (fromAcc && (!fromAcc.startDate || !d || d >= fromAcc.startDate)) {
        rawEvents.push({
          id: `WDR-${entry.id}`,
          date: d,
          timestamp: ts,
          accountId: fromAcc.id,
          accountName: fromAcc.name,
          source: 'PRIVE',
          title: entry.title || 'Tarik Pribadi (Prive)',
          note: entry.note,
          credit: 0,
          debit: amt,
          manualEntryId: entry.id,
        });
      }
    }
  }

  // Urutkan kronologis naik untuk menghitung saldo berjalan per rekening
  rawEvents.sort((a, b) => a.timestamp - b.timestamp);

  const runningByAcc = new Map<string, number>();
  const inByAcc = new Map<string, number>();
  const outByAcc = new Map<string, number>();
  const countByAcc = new Map<string, number>();

  const ledgerRows: AccountLedgerRow[] = rawEvents.map(ev => {
    const prev = runningByAcc.get(ev.accountId) || 0;
    const next = prev + ev.credit - ev.debit;
    runningByAcc.set(ev.accountId, next);
    if (ev.source !== 'SALDO_AWAL') {
      inByAcc.set(ev.accountId, (inByAcc.get(ev.accountId) || 0) + ev.credit);
      outByAcc.set(ev.accountId, (outByAcc.get(ev.accountId) || 0) + ev.debit);
      countByAcc.set(ev.accountId, (countByAcc.get(ev.accountId) || 0) + 1);
    }
    return { ...ev, runningBalance: next };
  });

  const summaries: AccountBalanceSummary[] = accounts.map(acc => ({
    account: acc,
    totalIn: inByAcc.get(acc.id) || 0,
    totalOut: outByAcc.get(acc.id) || 0,
    currentBalance: runningByAcc.get(acc.id) ?? Number(acc.initialBalance || 0),
    txCount: countByAcc.get(acc.id) || 0,
  }));

  const totalBalanceAll = summaries.reduce((sum, s) => sum + s.currentBalance, 0);

  // Tampilkan buku mutasi dari yang terbaru di atas
  return {
    summaries,
    ledgerRows: ledgerRows.reverse(),
    totalBalanceAll,
  };
}

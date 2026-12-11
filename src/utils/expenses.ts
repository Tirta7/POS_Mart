export interface OperationalExpense {
  id: string;
  date: string; // YYYY-MM-DD
  category: string;
  title: string;
  amount: number;
  paymentMethod: 'TUNAI' | 'TRANSFER' | 'QRIS' | 'KAS_KASIR' | string;
  picName: string;
  note?: string;
  createdAt?: string;
  updatedAt?: string;
}

export const EXPENSE_CATEGORIES = [
  { id: 'Listrik & Air', label: 'Listrik & Air', emoji: '⚡', color: '#ca8a04', bg: '#fef9c3' },
  { id: 'Parkir & Keamanan', label: 'Parkir & Keamanan', emoji: '🅿️', color: '#2563eb', bg: '#dbeafe' },
  { id: 'Plastik & Kemasan', label: 'Plastik & Kemasan', emoji: '🛍️', color: '#7c3aed', bg: '#ede9fe' },
  { id: 'Kebersihan & Sampah', label: 'Kebersihan & Sampah', emoji: '🧹', color: '#0d9488', bg: '#ccfbf1' },
  { id: 'Gaji & Uang Makan', label: 'Gaji & Uang Makan', emoji: '👨‍💼', color: '#16a34a', bg: '#dcfce7' },
  { id: 'Transport & Bongkar', label: 'Transport & Bongkar', emoji: '🚚', color: '#ea580c', bg: '#ffedd5' },
  { id: 'Perawatan Toko', label: 'Perawatan Toko', emoji: '🔧', color: '#475569', bg: '#f1f5f9' },
  { id: 'Lainnya', label: 'Lainnya', emoji: '🧾', color: '#dc2626', bg: '#fee2e2' },
] as const;

export const EXPENSES_STORAGE_KEY = 'pos_mart_operational_expenses_v1';
export const EXPENSES_UPDATED_EVENT = 'pos_mart_expenses_updated';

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

export function loadLocalExpenses(): OperationalExpense[] {
  try {
    const raw = localStorage.getItem(EXPENSES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveLocalExpenses(list: OperationalExpense[]): void {
  try {
    localStorage.setItem(EXPENSES_STORAGE_KEY, JSON.stringify(list));
    window.dispatchEvent(new CustomEvent(EXPENSES_UPDATED_EVENT, { detail: list }));
  } catch {}
}

export async function fetchExpensesFromServer(): Promise<OperationalExpense[]> {
  try {
    const res = await fetch('/api/saas/expenses', { headers: getHeaders() });
    if (!res.ok) return loadLocalExpenses();
    const data = await res.json();
    const list = Array.isArray(data?.expenses) ? data.expenses : [];
    saveLocalExpenses(list);
    return list;
  } catch {
    return loadLocalExpenses();
  }
}

export async function createExpenseOnServer(
  payload: Omit<OperationalExpense, 'id' | 'createdAt' | 'updatedAt'>
): Promise<{ expenses: OperationalExpense[]; synced: boolean }> {
  try {
    const res = await fetch('/api/saas/expenses', {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || 'Gagal menyimpan pengeluaran');
    }
    const data = await res.json();
    const list = Array.isArray(data?.expenses) ? data.expenses : [];
    saveLocalExpenses(list);
    return { expenses: list, synced: true };
  } catch {
    // Offline fallback
    const local = loadLocalExpenses();
    const item: OperationalExpense = {
      ...payload,
      id: `EXP-LOCAL-${Date.now()}`,
      createdAt: new Date().toISOString(),
    };
    const next = [item, ...local];
    saveLocalExpenses(next);
    return { expenses: next, synced: false };
  }
}

export async function updateExpenseOnServer(
  id: string,
  payload: Omit<OperationalExpense, 'id' | 'createdAt' | 'updatedAt'>
): Promise<{ expenses: OperationalExpense[]; synced: boolean }> {
  try {
    const res = await fetch(`/api/saas/expenses/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: getHeaders(),
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error('Gagal memperbarui pengeluaran');
    const data = await res.json();
    const list = Array.isArray(data?.expenses) ? data.expenses : [];
    saveLocalExpenses(list);
    return { expenses: list, synced: true };
  } catch {
    const local = loadLocalExpenses().map(e => (e.id === id ? { ...e, ...payload, updatedAt: new Date().toISOString() } : e));
    saveLocalExpenses(local);
    return { expenses: local, synced: false };
  }
}

export async function deleteExpenseOnServer(id: string): Promise<{ expenses: OperationalExpense[]; synced: boolean }> {
  try {
    const res = await fetch(`/api/saas/expenses/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: getHeaders(),
    });
    if (!res.ok) throw new Error('Gagal menghapus pengeluaran');
    const data = await res.json();
    const list = Array.isArray(data?.expenses) ? data.expenses : [];
    saveLocalExpenses(list);
    return { expenses: list, synced: true };
  } catch {
    const local = loadLocalExpenses().filter(e => e.id !== id);
    saveLocalExpenses(local);
    return { expenses: local, synced: false };
  }
}

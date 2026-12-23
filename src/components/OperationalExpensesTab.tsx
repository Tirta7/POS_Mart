import React, { useState, useMemo } from 'react';
import * as XLSX from 'xlsx';
import {
  Plus, Trash2, Edit3, Download, Search, Wallet, CheckCircle2, X
} from 'lucide-react';
import {
  EXPENSE_CATEGORIES,
  createExpenseOnServer,
  updateExpenseOnServer,
  deleteExpenseOnServer,
  type OperationalExpense,
} from '../utils/expenses';

import type { CashAccount } from '../utils/cashAccounts';
import { ensureAdminOtp } from '../utils/adminOtp';

interface Props {
  expenses: OperationalExpense[];
  onExpensesChange: (next: OperationalExpense[]) => void;
  accounts?: CashAccount[];
  grossSalesProfit: number;
  totalRevenue: number;
  startDate: string;
  endDate: string;
  defaultPicName?: string;
}

const formatIDR = (n: number) => 'Rp ' + Math.round(Number(n) || 0).toLocaleString('id-ID');

export const OperationalExpensesTab: React.FC<Props> = ({
  expenses,
  onExpensesChange,
  accounts = [],
  grossSalesProfit,
  totalRevenue,
  startDate,
  endDate,
  defaultPicName = 'Administrator',
}) => {
  const todayStr = (() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  })();

  // Form states
  const [editingId, setEditingId] = useState<string | null>(null);
  const [date, setDate] = useState<string>(todayStr);
  const [category, setCategory] = useState<string>('Listrik & Air');
  const [title, setTitle] = useState<string>('');
  const [amountStr, setAmountStr] = useState<string>('');
  const [paymentMethod, setPaymentMethod] = useState<string>('TUNAI');
  const [picName, setPicName] = useState<string>(defaultPicName);
  const [note, setNote] = useState<string>('');
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [toast, setToast] = useState<string | null>(null);

  // Filter states
  const [search, setSearch] = useState<string>('');
  const [filterCat, setFilterCat] = useState<string>('ALL');

  const filteredExpenses = useMemo(() => {
    return expenses.filter(e => {
      const d = (e.date || '').slice(0, 10);
      if (startDate && d && d < startDate) return false;
      if (endDate && d && d > endDate) return false;
      if (filterCat !== 'ALL' && e.category !== filterCat) return false;
      if (search.trim()) {
        const q = search.toLowerCase();
        const hay = `${e.title} ${e.category} ${e.picName} ${e.note || ''} ${e.paymentMethod}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [expenses, startDate, endDate, filterCat, search]);

  const totalFilteredExpense = useMemo(
    () => filteredExpenses.reduce((sum, e) => sum + (Number(e.amount) || 0), 0),
    [filteredExpenses]
  );

  const categoryTotals = useMemo(() => {
    const map = new Map<string, number>();
    for (const e of filteredExpenses) {
      map.set(e.category, (map.get(e.category) || 0) + (Number(e.amount) || 0));
    }
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
  }, [filteredExpenses]);

  const netProfitAfterExpenses = grossSalesProfit - totalFilteredExpense;

  const resetForm = () => {
    setEditingId(null);
    setDate(todayStr);
    setCategory('Listrik & Air');
    setTitle('');
    setAmountStr('');
    setPaymentMethod('TUNAI');
    setPicName(defaultPicName);
    setNote('');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const numericAmount = Number(String(amountStr).replace(/[^\d]/g, '')) || 0;
    if (!title.trim()) {
      alert('Keterangan pengeluaran wajib diisi (contoh: Bayar parkir, Token listrik).');
      return;
    }
    if (numericAmount <= 0) {
      alert('Nominal pengeluaran harus lebih dari Rp 0.');
      return;
    }

    setIsSaving(true);
    try {
      const payload = {
        date: date || todayStr,
        category,
        title: title.trim(),
        amount: numericAmount,
        paymentMethod,
        picName: picName.trim() || defaultPicName,
        note: note.trim(),
      };
      if (editingId) {
        const res = await updateExpenseOnServer(editingId, payload);
        onExpensesChange(res.expenses);
        setToast(`Pengeluaran "${payload.title}" berhasil diperbarui!`);
      } else {
        const res = await createExpenseOnServer(payload);
        onExpensesChange(res.expenses);
        setToast(`Pengeluaran "${payload.title}" (${formatIDR(numericAmount)}) tercatat & tersambung ke Laporan Keuangan!`);
      }
      resetForm();
      setTimeout(() => setToast(null), 4000);
    } finally {
      setIsSaving(false);
    }
  };

  const handleStartEdit = async (exp: OperationalExpense) => {
    const otpOk = await ensureAdminOtp({
      scope: 'DATA_MUTATION',
      actionLabel: `Edit Catatan Pengeluaran: ${exp.title}`,
    });
    if (!otpOk) return;
    setEditingId(exp.id);
    setDate((exp.date || todayStr).slice(0, 10));
    setCategory(exp.category || 'Lainnya');
    setTitle(exp.title || '');
    setAmountStr(String(Math.round(exp.amount || 0)));
    setPaymentMethod(exp.paymentMethod || 'TUNAI');
    setPicName(exp.picName || defaultPicName);
    setNote(exp.note || '');
  };

  const handleDelete = async (exp: OperationalExpense) => {
    const otpOk = await ensureAdminOtp({
      scope: 'DATA_MUTATION',
      actionLabel: `Hapus Catatan Pengeluaran: ${exp.title} (${formatIDR(exp.amount)})`,
    });
    if (!otpOk) return;
    if (!confirm(`Hapus catatan pengeluaran "${exp.title}" (${formatIDR(exp.amount)})?`)) return;
    const res = await deleteExpenseOnServer(exp.id);
    onExpensesChange(res.expenses);
    if (editingId === exp.id) resetForm();
  };

  const handleExportExcel = () => {
    const rows = filteredExpenses.map((e, idx) => ({
      No: idx + 1,
      Tanggal: e.date,
      Kategori: e.category,
      Keterangan: e.title,
      'Nominal (Rp)': e.amount,
      'Sumber Dana / Metode': e.paymentMethod,
      'Penanggung Jawab': e.picName,
      Catatan: e.note || '-',
    }));
    rows.push({
      No: rows.length + 1,
      Tanggal: '-',
      Kategori: 'RINGKASAN KEUANGAN',
      Keterangan: 'Total Pengeluaran Operasional',
      'Nominal (Rp)': totalFilteredExpense,
      'Sumber Dana / Metode': '-',
      'Penanggung Jawab': '-',
      Catatan: `Laba Kotor: ${formatIDR(grossSalesProfit)} | Laba Bersih Riil: ${formatIDR(netProfitAfterExpenses)}`,
    });
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Pengeluaran Operasional');
    XLSX.writeFile(wb, `Pengeluaran_Operasional_${todayStr}.xlsx`);
  };

  const getCatStyle = (catName: string) => {
    return EXPENSE_CATEGORIES.find(c => c.id === catName) || EXPENSE_CATEGORIES[EXPENSE_CATEGORIES.length - 1];
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '14px', flex: 1, minHeight: 0, overflowY: 'auto', paddingRight: '2px' }}>
      {toast && (
        <div style={{
          background: '#ecfdf5', border: '1px solid #86efac', color: '#065f46',
          borderRadius: '10px', padding: '10px 14px', fontSize: '12.5px', fontWeight: 700,
          display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0
        }}>
          <CheckCircle2 size={16} color="#059669" />
          <span>{toast}</span>
        </div>
      )}

      {/* RINGKASAN ARUS KAS KEUANGAN (TERKONEKSI KE LAPORAN PENJUALAN) */}
      <div style={{
        display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '12px', flexShrink: 0
      }}>
        <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '14px', padding: '14px 16px' }}>
          <div style={{ fontSize: '10.5px', fontWeight: 800, color: '#64748b', textTransform: 'uppercase' }}>Laba Kotor Penjualan</div>
          <div style={{ fontSize: '20px', fontWeight: 900, color: '#0f172a', marginTop: '4px' }}>{formatIDR(grossSalesProfit)}</div>
          <div style={{ fontSize: '11px', color: '#64748b', marginTop: '3px' }}>Dari omzet {formatIDR(totalRevenue)}</div>
        </div>
        <div style={{ background: '#fff1f2', border: '1px solid #fecdd3', borderRadius: '14px', padding: '14px 16px' }}>
          <div style={{ fontSize: '10.5px', fontWeight: 800, color: '#be123c', textTransform: 'uppercase' }}>Total Pengeluaran Operasional</div>
          <div style={{ fontSize: '20px', fontWeight: 900, color: '#dc2626', marginTop: '4px' }}>−{formatIDR(totalFilteredExpense)}</div>
          <div style={{ fontSize: '11px', color: '#9f1239', marginTop: '3px' }}>{filteredExpenses.length} catatan biaya periode ini</div>
        </div>
        <div style={{
          background: netProfitAfterExpenses >= 0 ? '#f0fdf4' : '#fef2f2',
          border: '1px solid', borderColor: netProfitAfterExpenses >= 0 ? '#bbf7d0' : '#fecaca',
          borderRadius: '14px', padding: '14px 16px'
        }}>
          <div style={{ fontSize: '10.5px', fontWeight: 800, color: netProfitAfterExpenses >= 0 ? '#15803d' : '#b91c1c', textTransform: 'uppercase' }}>
            Laba Bersih Riil (Setelah Biaya Ops)
          </div>
          <div style={{ fontSize: '20px', fontWeight: 900, color: netProfitAfterExpenses >= 0 ? '#166534' : '#dc2626', marginTop: '4px' }}>
            {formatIDR(netProfitAfterExpenses)}
          </div>
          <div style={{ fontSize: '11px', color: '#475569', marginTop: '3px' }}>
            Otomatis terhubung ke Kartu Laba Bersih di atas
          </div>
        </div>
      </div>

      {/* GRID UTAMA: FORM INPUT (KIRI) + TABEL RIWAYAT PENGELUARAN (KANAN) */}
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(300px, 360px) 1fr', gap: '14px', alignItems: 'start' }}>
        {/* FORM INPUT PENGELUARAN */}
        <form
          onSubmit={handleSubmit}
          style={{
            background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '14px', padding: '16px',
            display: 'flex', flexDirection: 'column', gap: '11px', boxShadow: '0 2px 6px rgba(0,0,0,0.02)'
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <div style={{ width: '32px', height: '32px', borderRadius: '9px', background: '#fee2e2', color: '#dc2626', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <Wallet size={16} />
              </div>
              <div>
                <h4 style={{ margin: 0, fontSize: '14px', fontWeight: 800, color: '#0f172a' }}>
                  {editingId ? 'Edit Pengeluaran' : 'Catat Pengeluaran Baru'}
                </h4>
                <div style={{ fontSize: '11px', color: '#64748b' }}>Parkir, listrik, air, plastik, gaji, dll.</div>
              </div>
            </div>
            {editingId && (
              <button type="button" onClick={resetForm} style={{ border: 'none', background: '#f1f5f9', borderRadius: '6px', padding: '4px 8px', fontSize: '11px', fontWeight: 700, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                <X size={12} /> Batal
              </button>
            )}
          </div>

          {/* Chip Kategori Cepat */}
          <div>
            <label style={{ display: 'block', fontSize: '11px', fontWeight: 800, color: '#475569', marginBottom: '5px' }}>KATEGORI PENGELUARAN</label>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px' }}>
              {EXPENSE_CATEGORIES.map(c => {
                const active = category === c.id;
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setCategory(c.id)}
                    style={{
                      border: '1px solid',
                      borderColor: active ? c.color : '#e2e8f0',
                      background: active ? c.bg : '#ffffff',
                      color: active ? c.color : '#475569',
                      borderRadius: '7px', padding: '4px 8px', fontSize: '11px', fontWeight: active ? 800 : 600,
                      cursor: 'pointer'
                    }}
                  >
                    {c.emoji} {c.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <label style={{ display: 'block', fontSize: '11px', fontWeight: 800, color: '#475569', marginBottom: '4px' }}>KETERANGAN / KEPERLUAN *</label>
            <input
              type="text"
              required
              placeholder="Contoh: Bayar parkir kurir / Token listrik toko"
              value={title}
              onChange={e => setTitle(e.target.value)}
              style={{ width: '100%', height: '36px', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0 10px', fontSize: '12.5px', color: '#0f172a' }}
            />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
            <div>
              <label style={{ display: 'block', fontSize: '11px', fontWeight: 800, color: '#475569', marginBottom: '4px' }}>NOMINAL (Rp) *</label>
              <input
                type="number"
                min={1}
                required
                placeholder="50000"
                value={amountStr}
                onChange={e => setAmountStr(e.target.value)}
                style={{ width: '100%', height: '36px', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0 10px', fontSize: '13px', fontWeight: 800, color: '#dc2626' }}
              />
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '11px', fontWeight: 800, color: '#475569', marginBottom: '4px' }}>TANGGAL</label>
              <input
                type="date"
                value={date}
                onChange={e => setDate(e.target.value)}
                style={{ width: '100%', height: '36px', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0 8px', fontSize: '12px', color: '#0f172a' }}
              />
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
            <div>
              <label style={{ display: 'block', fontSize: '11px', fontWeight: 800, color: '#475569', marginBottom: '4px' }}>SUMBER DANA</label>
              <select
                value={paymentMethod}
                onChange={e => setPaymentMethod(e.target.value)}
                style={{ width: '100%', height: '36px', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0 8px', fontSize: '12px', color: '#0f172a', background: '#fff' }}
              >
                {accounts.length > 0 && (
                  <optgroup label="Rekening / Dompet Usaha">
                    {accounts.map(acc => (
                      <option key={acc.id} value={acc.id}>🏦 {acc.name}</option>
                    ))}
                  </optgroup>
                )}
                <optgroup label="Metode Umum">
                  <option value="TUNAI">Kas Laci Tunai</option>
                  <option value="TRANSFER">Transfer Bank</option>
                  <option value="QRIS">QRIS / E-Wallet</option>
                  <option value="KAS_KASIR">Kas Kecil Toko</option>
                </optgroup>
              </select>
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '11px', fontWeight: 800, color: '#475569', marginBottom: '4px' }}>PENANGGUNG JAWAB</label>
              <input
                type="text"
                value={picName}
                onChange={e => setPicName(e.target.value)}
                style={{ width: '100%', height: '36px', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0 10px', fontSize: '12px', color: '#0f172a' }}
              />
            </div>
          </div>

          <div>
            <label style={{ display: 'block', fontSize: '11px', fontWeight: 800, color: '#475569', marginBottom: '4px' }}>CATATAN TAMBAHAN (OPSIONAL)</label>
            <input
              type="text"
              placeholder="No. struk PLN / nama petugas / catatan lain..."
              value={note}
              onChange={e => setNote(e.target.value)}
              style={{ width: '100%', height: '34px', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0 10px', fontSize: '12px', color: '#0f172a' }}
            />
          </div>

          <button
            type="submit"
            disabled={isSaving}
            style={{
              height: '40px', borderRadius: '9px', border: 'none',
              background: editingId ? '#2563eb' : '#dc2626', color: '#ffffff',
              fontSize: '13px', fontWeight: 800, cursor: isSaving ? 'wait' : 'pointer',
              display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px',
              marginTop: '2px'
            }}
          >
            <Plus size={16} />
            <span>{isSaving ? 'Menyimpan...' : (editingId ? 'Simpan Perubahan' : 'Catat Pengeluaran')}</span>
          </button>
        </form>

        {/* DAFTAR & RINGKASAN PENGELUARAN */}
        <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '14px', overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
          {/* Toolbar Filter */}
          <div style={{
            padding: '12px 14px', borderBottom: '1px solid #f1f5f9',
            display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <div style={{ position: 'relative' }}>
                <Search size={13} style={{ position: 'absolute', left: '9px', top: '50%', transform: 'translateY(-50%)', color: '#94a3b8' }} />
                <input
                  type="text"
                  placeholder="Cari biaya parkir, listrik..."
                  value={search}
                  onChange={e => setSearch(e.target.value)}
                  style={{ height: '33px', paddingLeft: '28px', paddingRight: '10px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '12px', width: '210px' }}
                />
              </div>
              <select
                value={filterCat}
                onChange={e => setFilterCat(e.target.value)}
                style={{ height: '33px', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0 8px', fontSize: '12px', background: '#fff' }}
              >
                <option value="ALL">Semua Kategori</option>
                {EXPENSE_CATEGORIES.map(c => (
                  <option key={c.id} value={c.id}>{c.emoji} {c.label}</option>
                ))}
              </select>
            </div>
            <button
              type="button"
              onClick={handleExportExcel}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: '5px',
                background: '#16a34a', color: '#ffffff', border: 'none',
                padding: '6px 12px', borderRadius: '8px', fontSize: '11.5px', fontWeight: 700, cursor: 'pointer'
              }}
            >
              <Download size={13} /> Ekspor Excel
            </button>
          </div>

          {/* Ringkasan per Kategori (Pills) */}
          {categoryTotals.length > 0 && (
            <div style={{ padding: '10px 14px', background: '#f8fafc', borderBottom: '1px solid #f1f5f9', display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
              {categoryTotals.map(([cat, amt]) => {
                const st = getCatStyle(cat);
                return (
                  <span key={cat} style={{
                    background: st.bg, color: st.color, fontSize: '11px', fontWeight: 800,
                    padding: '3px 9px', borderRadius: '999px'
                  }}>
                    {st.emoji} {cat}: {formatIDR(amt)}
                  </span>
                );
              })}
            </div>
          )}

          {/* Tabel Riwayat Pengeluaran */}
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
              <thead>
                <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0', color: '#64748b', fontSize: '10.5px', textTransform: 'uppercase' }}>
                  <th style={{ padding: '10px 12px', textAlign: 'left' }}>Tanggal</th>
                  <th style={{ padding: '10px 12px', textAlign: 'left' }}>Kategori</th>
                  <th style={{ padding: '10px 12px', textAlign: 'left' }}>Keterangan</th>
                  <th style={{ padding: '10px 12px', textAlign: 'left' }}>Sumber Dana</th>
                  <th style={{ padding: '10px 12px', textAlign: 'right' }}>Nominal</th>
                  <th style={{ padding: '10px 12px', textAlign: 'center', width: '90px' }}>Aksi</th>
                </tr>
              </thead>
              <tbody>
                {filteredExpenses.length === 0 ? (
                  <tr>
                    <td colSpan={6} style={{ padding: '42px 16px', textAlign: 'center', color: '#94a3b8' }}>
                      Belum ada catatan pengeluaran operasional pada periode ini. Gunakan form di kiri untuk mencatat biaya parkir, listrik, air, dll.
                    </td>
                  </tr>
                ) : (
                  filteredExpenses.map((exp, idx) => {
                    const st = getCatStyle(exp.category);
                    return (
                      <tr key={exp.id} style={{ borderBottom: '1px solid #f1f5f9', background: idx % 2 === 0 ? '#ffffff' : '#fafafa' }}>
                        <td style={{ padding: '10px 12px', fontWeight: 700, color: '#334155', whiteSpace: 'nowrap' }}>{exp.date}</td>
                        <td style={{ padding: '10px 12px' }}>
                          <span style={{ background: st.bg, color: st.color, padding: '3px 8px', borderRadius: '6px', fontSize: '11px', fontWeight: 700, whiteSpace: 'nowrap' }}>
                            {st.emoji} {exp.category}
                          </span>
                        </td>
                        <td style={{ padding: '10px 12px' }}>
                          <div style={{ fontWeight: 700, color: '#0f172a' }}>{exp.title}</div>
                          {(exp.note || exp.picName) && (
                            <div style={{ fontSize: '10.5px', color: '#64748b', marginTop: '2px' }}>
                              PIC: {exp.picName}{exp.note ? ` • ${exp.note}` : ''}
                            </div>
                          )}
                        </td>
                        <td style={{ padding: '10px 12px', color: '#475569', fontWeight: 600 }}>
                          {accounts.find(a => a.id === exp.paymentMethod)?.name || exp.paymentMethod}
                        </td>
                        <td style={{ padding: '10px 12px', textAlign: 'right', fontWeight: 900, color: '#dc2626', whiteSpace: 'nowrap' }}>
                          −{formatIDR(exp.amount)}
                        </td>
                        <td style={{ padding: '10px 12px', textAlign: 'center' }}>
                          <div style={{ display: 'inline-flex', gap: '5px' }}>
                            <button
                              type="button"
                              onClick={() => handleStartEdit(exp)}
                              title="Edit"
                              style={{ border: '1px solid #cbd5e1', background: '#fff', color: '#334155', borderRadius: '6px', padding: '4px 6px', cursor: 'pointer' }}
                            >
                              <Edit3 size={13} />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDelete(exp)}
                              title="Hapus"
                              style={{ border: '1px solid #fecaca', background: '#fef2f2', color: '#dc2626', borderRadius: '6px', padding: '4px 6px', cursor: 'pointer' }}
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
};
